import { createHmac, timingSafeEqual } from "node:crypto";

// Unsubscribe links have to be clicked from a stranger's inbox. The marketing
// site proxies /api/email and answers with gateway Basic auth before this app
// ever sees the request, so the link host is the CRM's own origin, not
// NEXT_PUBLIC_APP_URL. The token is HMAC'd so a guessable lead id is not enough
// to opt someone out, and so the address travels with the link if the row is
// later deleted. Legacy ?lead_id= / ?prospect_id= links stay accepted in the
// route: mail already sitting in inboxes must keep working.

export const FALLBACK_CRM_ORIGIN = "https://fullstack-crm-nine.vercel.app";

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type UnsubscribeSubject = {
  kind: "lead" | "prospect";
  id: string;
  email?: string | null;
};

function signingSecret(): string {
  const dedicated = process.env.UNSUBSCRIBE_SECRET || process.env.SESSION_SECRET;
  if (dedicated && dedicated.length >= 16) return dedicated;
  return `${process.env.APP_PASSWORD || ""}:${process.env.CRON_SECRET || ""}`;
}

/** Host that reaches this app without the marketing gateway's Basic challenge. */
export function crmDirectOrigin(): string {
  const dedicated = (process.env.CRM_DIRECT_URL || process.env.UNSUBSCRIBE_BASE_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (dedicated.startsWith("https://")) return dedicated;

  const configured = (process.env.NEXT_PUBLIC_APP_URL || "").trim().replace(/\/+$/, "");
  let configuredHost = "";
  try { configuredHost = new URL(configured).hostname; } catch { configuredHost = ""; }
  if (configured.startsWith("https://") && /\.vercel\.app$/i.test(configuredHost) && !/your-deployed-domain/i.test(configured)) {
    return configured;
  }

  const production = (process.env.VERCEL_PROJECT_PRODUCTION_URL || "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (production.endsWith(".vercel.app")) return `https://${production}`;

  return FALLBACK_CRM_ORIGIN;
}

export function signUnsubscribeToken(input: UnsubscribeSubject): string {
  const id = input.id.trim();
  if (!ID.test(id)) throw new Error("Invalid unsubscribe subject");
  const email = (input.email || "").trim().toLowerCase();
  const payload = Buffer.from(JSON.stringify({
    k: input.kind,
    id,
    e: EMAIL.test(email) ? email : "",
  })).toString("base64url");
  const sig = createHmac("sha256", signingSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyUnsubscribeToken(token: string | null | undefined): UnsubscribeSubject | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = createHmac("sha256", signingSecret()).update(payload).digest("base64url");
  const actualBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (parsed.k !== "lead" && parsed.k !== "prospect") return null;
    if (typeof parsed.id !== "string" || !ID.test(parsed.id)) return null;
    const email = typeof parsed.e === "string" ? parsed.e : "";
    return { kind: parsed.k, id: parsed.id, email: EMAIL.test(email) ? email : undefined };
  } catch {
    return null;
  }
}

export function unsubscribeLink(subject: UnsubscribeSubject): string {
  const token = signUnsubscribeToken(subject);
  return `${crmDirectOrigin()}/api/email/unsubscribe?token=${encodeURIComponent(token)}`;
}
