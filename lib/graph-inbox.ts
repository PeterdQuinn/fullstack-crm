// Microsoft Graph reader for the owner's Outlook mailbox.
//
// WHY GRAPH AND NOT AN INBOUND WEBHOOK: the domain's MX points at Microsoft 365
// (fullstackservicesllc-net.mail.protection.outlook.com), and outbound mail sets
// Reply-To: owner@fullstackservicesllc.net — so prospect replies land in a real
// Outlook inbox, not in Resend. Resend can only deliver inbound mail for a
// domain whose MX points at Resend. Polling Graph keeps replies exactly where
// the owner already reads them and mirrors a copy into the CRM, rather than
// diverting the mailbox to a subdomain.
//
// Auth is app-only (client credentials), so no user sits in the loop and the
// cron can run unattended. The app registration needs Mail.Read and
// Mail.ReadWrite application permissions with admin consent.

import { cleanReplyContent } from "./reply-content";

const GRAPH = "https://graph.microsoft.com/v1.0";

export type GraphMessage = {
  id: string;
  subject: string | null;
  bodyPreview: string | null;
  receivedDateTime: string;
  isRead: boolean;
  from?: { emailAddress?: { address?: string; name?: string } };
  body?: { contentType?: string; content?: string };
  conversationId?: string;
};

export function graphConfigured(): boolean {
  return Boolean(
    process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET && process.env.MS_MAILBOX
  );
}

/** Missing-config reason, or null when Graph can be used. */
export function graphMissingReason(): string | null {
  const missing = (["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MS_MAILBOX"] as const).filter(
    (k) => !process.env[k]
  );
  return missing.length ? `Microsoft Graph not configured — missing ${missing.join(", ")}` : null;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

export async function graphToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) return cachedToken.value;

  const res = await fetch(`https://login.microsoftonline.com/${process.env.MS_TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.MS_CLIENT_ID!,
      client_secret: process.env.MS_CLIENT_SECRET!,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    throw new Error(`Graph token failed (${res.status}): ${json.error_description || json.error || "unknown"}`);
  }
  cachedToken = { value: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
  return cachedToken.value;
}

function mailboxAddress(value?: string | null): string | null {
  const match = (value || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0].toLowerCase() : null;
}

/** Mailboxes that can receive a reply. The primary is required; the rest are best-effort. */
export function replyMailboxes(): string[] {
  const found = [
    process.env.MS_MAILBOX,
    process.env.OUTREACH_REPLY_TO,
    process.env.INSURANCE_REPLY_TO,
    process.env.REPLY_TO_EMAIL,
    process.env.RESEND_REPLY_TO,
  ].map(mailboxAddress).filter((value): value is string => Boolean(value));
  return [...new Set(found)];
}

async function listFolder(mailbox: string, folder: string, since: string, pageSize: number): Promise<GraphMessage[]> {
  const token = await graphToken();
  const select = "id,subject,bodyPreview,receivedDateTime,isRead,from,body,conversationId";
  const filter = `receivedDateTime ge ${since}`;
  const queries = [
    new URLSearchParams({ $filter: filter, $top: String(pageSize), $orderby: "receivedDateTime desc", $select: select }),
    new URLSearchParams({ $filter: filter, $top: String(pageSize), $select: select }),
  ];
  let response: Response | null = null;
  let json: { value?: GraphMessage[]; error?: { message?: string } } = {};
  for (const params of queries) {
    response = await fetch(
      `${GRAPH}/users/${encodeURIComponent(mailbox)}/mailFolders/${folder}/messages?${params}`,
      { headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' } }
    );
    json = await response.json().catch(() => ({}));
    if (response.ok) break;
  }
  if (!response?.ok) {
    throw new Error(`Graph fetch failed (${response?.status ?? 0}): ${json.error?.message || "unknown"}`);
  }
  return json.value ?? [];
}

/** Recent inbox messages, newest first, regardless of read state.
 *
 * Outlook read state cannot be the processing marker: the owner may read a
 * reply before the daily CRM poll. `outreach_log.provider_message_id` plus its
 * received/processed status is the durable CRM-side marker instead.
 *
 * Also reads Junk: cold mail that fails SPF lands there, and so do the replies
 * a recipient sends from that folder. A second mailbox is polled when Reply-To
 * is not MS_MAILBOX, because Graph only sees the mailbox it is pointed at.
 */
export async function fetchRecentInbox(limit = 150, days = 14): Promise<GraphMessage[]> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const mailboxes = replyMailboxes();
  const primary = mailboxAddress(process.env.MS_MAILBOX);
  if (!primary) throw new Error("Microsoft Graph not configured — missing MS_MAILBOX");
  const collected = new Map<string, GraphMessage>();
  const page = Math.min(50, limit);

  for (const mailbox of mailboxes.length ? mailboxes : [primary]) {
    let inbox: GraphMessage[];
    try {
      inbox = await listFolder(mailbox, "inbox", since, page);
    } catch (error) {
      if (mailbox === primary) throw error;
      console.error(`Reply mailbox ${mailbox} could not be read:`, error instanceof Error ? error.message : error);
      continue;
    }
    for (const message of inbox) collected.set(message.id, message);
    try {
      for (const message of await listFolder(mailbox, "junkemail", since, page)) collected.set(message.id, message);
    } catch (error) {
      console.error(`Junk folder for ${mailbox} could not be read:`, error instanceof Error ? error.message : error);
    }
  }

  return [...collected.values()]
    .sort((a, b) => Date.parse(b.receivedDateTime) - Date.parse(a.receivedDateTime))
    .slice(0, limit);
}

export async function markRead(messageId: string): Promise<void> {
  const token = await graphToken();
  const res = await fetch(`${GRAPH}/users/${encodeURIComponent(process.env.MS_MAILBOX!)}/messages/${messageId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ isRead: true }),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(`Graph mark-read failed (${res.status}): ${json.error?.message || "unknown"}`);
  }
}

/**
 * Plain text of a reply, with quoted history removed.
 *
 * The classifier reads far better without the original email quoted underneath;
 * left in, every reply contains our own pitch and skews the categorisation.
 */
export function replyText(m: GraphMessage): string {
  const raw = m.body?.contentType === "html" ? stripHtml(m.body?.content || "") : m.body?.content || m.bodyPreview || "";
  return cleanReplyContent(stripQuotedHistory(raw)).slice(0, 4000);
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n");
}

function stripQuotedHistory(text: string): string {
  const markers = [
    /^\s*On .+ wrote:\s*$/im,
    /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/im,
    /^\s*_{5,}\s*$/m,
    /^\s*From:\s.+$/im,
    /^\s*Sent from my /im,
  ];
  let cut = text.length;
  for (const re of markers) {
    const m = re.exec(text);
    if (m && m.index < cut) cut = m.index;
  }
  return text.slice(0, cut);
}
