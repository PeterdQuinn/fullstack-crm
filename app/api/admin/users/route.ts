import { NextRequest, NextResponse } from "next/server";
import { basicCredentials, matchesSeedBasic, readSession, SESSION_COOKIE } from "@/lib/session";
import { createAccount, listAccounts, updateAccount, type AccountRole } from "@/lib/users";

export const dynamic = "force-dynamic";

const USERNAME = /^[A-Za-z0-9._-]{2,64}$/;

async function admin(req: NextRequest): Promise<boolean> {
  const session = await readSession(req.cookies.get(SESSION_COOKIE)?.value);
  if (session?.role === "admin") return true;
  const presented = basicCredentials(req.headers.get("authorization"));
  return Boolean(presented && matchesSeedBasic(presented.username, presented.password));
}

export async function GET(req: NextRequest) {
  if (!(await admin(req))) return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  try {
    return NextResponse.json({ users: await listAccounts() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not list users." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await admin(req))) return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  const role: AccountRole = body.role === "admin" ? "admin" : "operator";
  if (!USERNAME.test(username)) {
    return NextResponse.json({ error: "Username must be 2–64 letters, numbers, dots, underscores, or hyphens." }, { status: 400 });
  }
  if (password.length < 10) {
    return NextResponse.json({ error: "Password must be at least 10 characters." }, { status: 400 });
  }
  try {
    const account = await createAccount(username, password, role);
    return NextResponse.json({ user: account }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not create user.";
    return NextResponse.json({ error: message }, { status: message.includes("already") ? 409 : 500 });
  }
}

export async function PATCH(req: NextRequest) {
  if (!(await admin(req))) return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const id = String(body.id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "A user id is required." }, { status: 400 });
  const password = body.password === undefined ? undefined : String(body.password);
  if (password !== undefined && password.length < 10) {
    return NextResponse.json({ error: "Password must be at least 10 characters." }, { status: 400 });
  }
  if (password === undefined && typeof body.disabled !== "boolean") {
    return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
  }
  try {
    await updateAccount(id, { disabled: typeof body.disabled === "boolean" ? body.disabled : undefined, password });
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not update user." }, { status: 500 });
  }
}
