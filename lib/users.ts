import { createClient } from "@supabase/supabase-js";
import { hashPassword, verifyPassword } from "@/lib/passwords";

export type AccountRole = "admin" | "operator";

export interface Account {
  id: string;
  username: string;
  role: AccountRole;
}

function missingRelation(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache|app_users/i.test(error.message || "");
}

function db() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal || AbortSignal.timeout(4000) }) },
  });
}

function databaseConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

let dummyHash: string | null = null;
function timingPad(): string {
  dummyHash ||= hashPassword("not-a-real-password");
  return dummyHash;
}

export async function authenticateUser(username: string, password: string): Promise<Account | null> {
  if (!databaseConfigured()) return null;
  const name = username.trim();
  const { data, error } = await db().from("app_users")
    .select("id, username, password_hash, role, disabled")
    .eq("username", name)
    .maybeSingle();
  if (error) {
    if (missingRelation(error)) return null;
    throw new Error(error.message);
  }
  const matches = verifyPassword(password, data?.password_hash || timingPad());
  if (!data || data.disabled || !matches) return null;
  if (data.role !== "admin" && data.role !== "operator") return null;
  return { id: data.id, username: data.username, role: data.role };
}

/**
 * Insert the env seed admin the first time that password is used.
 * Never overwrite an existing hash: Peter can change the database password
 * later, and the env password keeps working beside it so the marketing
 * gateway cannot lock him out.
 */
export async function ensureSeedAdmin(username: string, password: string): Promise<{ id: string } | null> {
  if (!databaseConfigured() || !username || !password) return null;
  const client = db();
  const { data, error } = await client.from("app_users").select("id").eq("username", username).maybeSingle();
  if (error) {
    if (missingRelation(error)) return null;
    throw new Error(error.message);
  }
  if (data?.id) return { id: data.id };
  const inserted = await client.from("app_users").insert({
    username,
    password_hash: hashPassword(password),
    role: "admin",
  }).select("id").single();
  if (inserted.error) {
    if (/duplicate|unique/i.test(inserted.error.message || "")) {
      const again = await client.from("app_users").select("id").eq("username", username).maybeSingle();
      return again.data?.id ? { id: again.data.id } : null;
    }
    if (missingRelation(inserted.error)) return null;
    throw new Error(inserted.error.message);
  }
  return { id: inserted.data.id };
}

export async function listAccounts(): Promise<Array<Account & { disabled: boolean; created_at: string }>> {
  const { data, error } = await db().from("app_users")
    .select("id, username, role, disabled, created_at")
    .order("created_at", { ascending: true });
  if (error) throw new Error(missingRelation(error) ? "Apply migration 036 before adding users." : error.message);
  return data || [];
}

export async function createAccount(username: string, password: string, role: AccountRole): Promise<Account> {
  const { data, error } = await db().from("app_users").insert({
    username,
    password_hash: hashPassword(password),
    role,
  }).select("id, username, role").single();
  if (error) {
    if (/duplicate|unique/i.test(error.message || "")) throw new Error("That username is already in use.");
    throw new Error(missingRelation(error) ? "Apply migration 036 before adding users." : error.message);
  }
  return data;
}

export async function updateAccount(id: string, patch: { disabled?: boolean; password?: string }): Promise<void> {
  const changes: { disabled?: boolean; password_hash?: string; updated_at: string } = {
    updated_at: new Date().toISOString(),
  };
  if (typeof patch.disabled === "boolean") changes.disabled = patch.disabled;
  if (patch.password) changes.password_hash = hashPassword(patch.password);
  const { error } = await db().from("app_users").update(changes).eq("id", id);
  if (error) throw new Error(error.message);
}
