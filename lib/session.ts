// Signed session cookie for the operator login.
//
// The CRM has always authenticated with APP_USERNAME / APP_PASSWORD over HTTP
// Basic. That still works, but a browser Basic prompt cannot be driven from a
// styled login form, so the form exchanges the same credentials for a signed
// cookie instead. Same secret, same single operator — only the transport is new.
//
// Web Crypto is used (not node:crypto) so middleware can verify this on the edge.

const encoder = new TextEncoder();

export const SESSION_COOKIE = "fscrm_session";
export const WORKSPACE_COOKIE = "fscrm_workspace";
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

export type Workspace = "fss" | "producerforge";
export type AccountRole = "admin" | "operator";

export interface SessionIdentity {
  id: string;
  username: string;
  role: AccountRole;
}

function secret(): string {
  // SESSION_SECRET when set. The fallback derives from credentials that already
  // exist so nothing breaks without it, but CRON_SECRET is shared with GitHub
  // Actions and every scheduler that has ever held it: half the signing key
  // lives outside this system. Set SESSION_SECRET to a long random value and
  // that stops being true. Changing it signs everyone out once, nothing more.
  const dedicated = process.env.SESSION_SECRET;
  if (dedicated && dedicated.length >= 16) return dedicated;
  return `${process.env.APP_PASSWORD || ""}:${process.env.CRON_SECRET || ""}`;
}

async function hmac(payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function bytesToBase64Url(value: string): string {
  const bytes = encoder.encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToString(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function signaturesMatch(expected: string, signature: string): boolean {
  if (expected.length !== signature.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return mismatch === 0;
}

export function seedIdentities(): Array<{ username: string; password: string }> {
  const pairs: Array<{ username: string; password: string }> = [];
  const add = (username?: string, password?: string) => {
    if (!username || !password) return;
    if (pairs.some((pair) => pair.username === username && pair.password === password)) return;
    pairs.push({ username, password });
  };
  add(process.env.APP_USERNAME, process.env.APP_PASSWORD);
  add(process.env.SEED_ADMIN_USERNAME, process.env.SEED_ADMIN_PASSWORD);
  add(process.env.CRM_GATEWAY_USERNAME, process.env.CRM_GATEWAY_PASSWORD);
  return pairs;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

/** Env passwords the marketing gateway and the original operator still present. */
export function matchesSeedBasic(username: string, password: string): boolean {
  const user = String(username || "");
  const pass = String(password || "");
  let ok = false;
  for (const pair of seedIdentities()) {
    const userOk = safeEqual(user, pair.username);
    const passOk = safeEqual(pass, pair.password);
    ok = ok || (userOk && passOk);
  }
  return ok;
}

export function seedUsernameFor(username: string): string | null {
  for (const pair of seedIdentities()) if (pair.username === username) return pair.username;
  return null;
}

export function basicCredentials(header: string | null): { username: string; password: string } | null {
  if (!header || !header.startsWith("Basic ")) return null;
  let decoded: string;
  try { decoded = atob(header.slice("Basic ".length)); } catch { return null; }
  const sep = decoded.indexOf(":");
  if (sep < 0) return null;
  return { username: decoded.slice(0, sep), password: decoded.slice(sep + 1) };
}

/**
 * Legacy tokens are `<username>.<expiry>.<hmac>` for the env operator.
 * New tokens are `v2.<payload>.<hmac>` and carry the database user id and role.
 */
export async function createSessionToken(usernameOrUser: string | SessionIdentity): Promise<string> {
  if (typeof usernameOrUser === "string") {
    const payload = `${usernameOrUser}.${Date.now() + SESSION_MAX_AGE * 1000}`;
    return `${payload}.${await hmac(payload)}`;
  }
  const encoded = bytesToBase64Url(JSON.stringify({
    id: usernameOrUser.id,
    username: usernameOrUser.username,
    role: usernameOrUser.role,
    exp: Date.now() + SESSION_MAX_AGE * 1000,
  }));
  return `v2.${encoded}.${await hmac(`v2.${encoded}`)}`;
}

export async function readSession(token: string | undefined): Promise<SessionIdentity | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  if (parts[0] === "v2") {
    const [, encoded, signature] = parts;
    if (!signaturesMatch(await hmac(`v2.${encoded}`), signature)) return null;
    try {
      const parsed = JSON.parse(base64UrlToString(encoded));
      if (parsed.role !== "admin" && parsed.role !== "operator") return null;
      if (typeof parsed.username !== "string" || !parsed.username || typeof parsed.id !== "string" || !parsed.id) return null;
      if (!Number.isFinite(parsed.exp) || parsed.exp <= Date.now()) return null;
      return { id: parsed.id, username: parsed.username, role: parsed.role };
    } catch {
      return null;
    }
  }

  const [username, expiry, signature] = parts;
  // Only the env operator's tokens use this shape. A renamed operator, or a
  // token whose signature was made for a different username, does not pass.
  if (!seedUsernameFor(username)) return null;
  if (!signaturesMatch(await hmac(`${username}.${expiry}`), signature)) return null;
  const expiresAt = Number(expiry);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  return { id: "seed", username, role: "admin" };
}

export async function verifySessionToken(token: string | undefined): Promise<boolean> {
  return (await readSession(token)) !== null;
}

export async function createWorkspaceToken(workspace: Workspace): Promise<string> {
  const payload = `${workspace}.${Date.now() + SESSION_MAX_AGE * 1000}`;
  return `${payload}.${await hmac(payload)}`;
}

export async function verifyWorkspaceToken(token: string | undefined): Promise<Workspace | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || (parts[0] !== "fss" && parts[0] !== "producerforge")) return null;
  const [workspace, expiry, signature] = parts;
  const expected = await hmac(`${workspace}.${expiry}`);
  if (expected.length !== signature.length) return null;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  if (mismatch !== 0) return null;
  return Number(expiry) > Date.now() ? (workspace as Workspace) : null;
}
