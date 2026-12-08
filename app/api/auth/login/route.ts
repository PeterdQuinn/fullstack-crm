import { NextRequest, NextResponse } from "next/server";
import { createSessionToken, matchesSeedBasic, seedIdentities, SESSION_COOKIE, SESSION_MAX_AGE } from "@/lib/session";
import { authenticateUser, ensureSeedAdmin } from "@/lib/users";

export const dynamic = "force-dynamic";

// Best-effort brute-force brake. Per-instance memory, so a serverless fleet
// weakens it — it is a brake, not a lock.
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const attempts = new Map<string, { count: number; first: number }>();

function tooManyAttempts(ip: string): boolean {
  const now = Date.now();
  const seen = attempts.get(ip);
  if (!seen || now - seen.first > ATTEMPT_WINDOW_MS) return false;
  return seen.count >= MAX_ATTEMPTS;
}

function recordFailure(ip: string): void {
  const now = Date.now();
  const seen = attempts.get(ip);
  if (!seen || now - seen.first > ATTEMPT_WINDOW_MS) attempts.set(ip, { count: 1, first: now });
  else seen.count++;
  if (attempts.size > 5000) {
    for (const [key, value] of attempts) if (now - value.first > ATTEMPT_WINDOW_MS) attempts.delete(key);
  }
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
  if (tooManyAttempts(ip)) {
    return NextResponse.json(
      { error: "Too many sign-in attempts. Try again in a few minutes." },
      { status: 429, headers: { "Retry-After": "900" } }
    );
  }

  const { username, password } = await req.json().catch(() => ({ username: "", password: "" }));
  const name = String(username || "");
  const pass = String(password || "");
  const seedOk = matchesSeedBasic(name, pass);
  const seed = seedOk ? seedIdentities().find((pair) => pair.username === name && pair.password === pass) : undefined;

  let account: { id: string; username: string; role: "admin" | "operator" } | null = null;
  let databaseUnavailable = false;
  try {
    account = await authenticateUser(name, pass);
  } catch (error) {
    databaseUnavailable = true;
    console.error("Account lookup failed:", error instanceof Error ? error.message : error);
  }

  if (seedOk && seed) {
    // The env password always opens the seed admin, even when the users table
    // is missing or the database is down. That is what keeps Peter and the
    // marketing gateway from being locked out by this migration.
    let seeded: { id: string } | null = null;
    try { seeded = await ensureSeedAdmin(seed.username, seed.password); } catch (error) {
      console.error("Seed admin was not written:", error instanceof Error ? error.message : error);
    }
    account = { id: seeded?.id || account?.id || "seed", username: seed.username, role: "admin" };
  }

  if (!account) {
    if (databaseUnavailable && seedIdentities().length === 0) {
      return NextResponse.json({ error: "Sign-in is not configured on this server." }, { status: 500 });
    }
    recordFailure(ip);
    return NextResponse.json({ error: "Incorrect username or password." }, { status: 401 });
  }
  attempts.delete(ip);

  const response = NextResponse.json({ success: true });
  response.cookies.set({
    name: SESSION_COOKIE,
    value: await createSessionToken(account),
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
  return response;
}
