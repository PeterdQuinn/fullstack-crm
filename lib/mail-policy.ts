// Cold outreach and transactional mail are different reputations.
// Transactional mail (booking links, digests, cron alerts) stays on
// RESEND_FROM_EMAIL. Cold outreach uses OUTREACH_FROM_EMAIL when that is set,
// and otherwise keeps today's sender so a deploy does not start mailing from
// an unverified domain.

export function transactionalFrom(): string {
  return (process.env.RESEND_FROM_EMAIL || "peter@fullstackservicesllc.net").trim();
}

export function transactionalReplyTo(): string {
  return (process.env.REPLY_TO_EMAIL || "owner@fullstackservicesllc.net").trim();
}

export function outreachDomain(): string {
  const explicit = (process.env.OUTREACH_DOMAIN || "").trim().toLowerCase().replace(/^@/, "");
  if (explicit) return explicit;
  const from = (process.env.OUTREACH_FROM_EMAIL || "").trim().toLowerCase();
  return from.split("@")[1] || "";
}

export function outreachFrom(): string {
  const configured = (process.env.OUTREACH_FROM_EMAIL || "").trim();
  if (!configured) return transactionalFrom();
  if (configured.includes("@")) return configured;
  return `hello@${configured}`;
}

export function outreachReplyTo(): string {
  return (process.env.OUTREACH_REPLY_TO || process.env.INSURANCE_REPLY_TO || transactionalReplyTo()).trim();
}

export function insuranceColdFrom(): string {
  return (process.env.OUTREACH_FROM_EMAIL || process.env.INSURANCE_FROM_EMAIL || process.env.RESEND_FROM_EMAIL || "peter@fullstackservicesllc.net").trim();
}

export function insuranceColdReplyTo(): string {
  return (process.env.OUTREACH_REPLY_TO || process.env.INSURANCE_REPLY_TO || process.env.RESEND_FROM_EMAIL || "owner@fullstackservicesllc.net").trim();
}

export function isColdMessageType(messageType?: string | null): boolean {
  return /^(email_[123]|insurance_touch_[123])$/.test(messageType || "");
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.floor(parsed);
}

/** Midnight in America/Phoenix as an ISO timestamp. Phoenix does not observe DST. */
export function phoenixDayStartIso(now = new Date()): string {
  const shifted = new Date(now.getTime() - 7 * 60 * 60 * 1000);
  const day = shifted.toISOString().slice(0, 10);
  return new Date(`${day}T07:00:00.000Z`).toISOString();
}

function phoenixDayIndex(now: Date): number {
  const shifted = new Date(now.getTime() - 7 * 60 * 60 * 1000);
  return Math.floor(Date.parse(`${shifted.toISOString().slice(0, 10)}T00:00:00Z`) / 86_400_000);
}

/**
 * Cold emails allowed today.
 * OUTREACH_DAILY_CAP (else DAILY_SEND_CAP, else 40) is the ceiling.
 * When OUTREACH_WARMUP_START is YYYY-MM-DD, the allowance starts at
 * OUTREACH_WARMUP_INITIAL (default 5) and grows by OUTREACH_WARMUP_DAILY_INCREMENT
 * (default 2) each Phoenix day until it reaches the ceiling.
 */
export function outreachDailyCap(now = new Date()): number {
  const cap = positiveInt(process.env.OUTREACH_DAILY_CAP || process.env.DAILY_SEND_CAP, 40);
  const start = (process.env.OUTREACH_WARMUP_START || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return cap;
  const initial = positiveInt(process.env.OUTREACH_WARMUP_INITIAL, 5);
  const step = positiveInt(process.env.OUTREACH_WARMUP_DAILY_INCREMENT, 2);
  const startIndex = Math.floor(Date.parse(`${start}T00:00:00Z`) / 86_400_000);
  const days = Math.max(0, phoenixDayIndex(now) - startIndex);
  return Math.max(1, Math.min(cap, initial + days * step));
}

/** How many cold emails one cron invocation may start. Stops a 40-mail burst. */
export function coldBurstPerRun(): number {
  const burst = positiveInt(process.env.OUTREACH_BURST_PER_RUN, 3);
  return Math.max(1, Math.min(burst, outreachDailyCap()));
}

export function coldGapMs(): number {
  const seconds = Number(process.env.OUTREACH_MIN_GAP_SECONDS);
  const value = Number.isFinite(seconds) && seconds >= 0 ? seconds : 8;
  return Math.min(value, 30) * 1000;
}

let lastColdSendAt = 0;

/** Shared by HVAC and insurance so two pipelines cannot burst at the same moment. */
export async function waitForColdGap(): Promise<void> {
  const wait = lastColdSendAt + coldGapMs() - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastColdSendAt = Date.now();
}

export function listUnsubscribeHeaders(html: string): Record<string, string> | undefined {
  const match = html.match(/https?:\/\/[^"'\s<>]+\/(?:api\/email\/)?unsubscribe\?token=[^"'\s<>&]+/);
  if (!match) return undefined;
  const url = match[0].replace(/&amp;/g, "&");
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** Multipart plain text. HTML-only cold mail is a common spam-folder signal. */
export function textPart(html: string, bodyText?: string | null): string {
  const stored = (bodyText || "").trim();
  if (stored && !stored.startsWith("<")) return stored;
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>/gi, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
