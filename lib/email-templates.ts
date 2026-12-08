// Single source of truth for outbound outreach email rendering (automation
// emails 1–3 + the shared footer). Used by BOTH the cron send phase
// (lib/automation.ts) and the manual copy-paste Email Queue
// (app/api/email/queue) so the two never drift.
//
// The footer carries the physical mailing address (CAN-SPAM) plus a signed
// one-click unsubscribe URL on the CRM's own origin. The marketing site's
// proxy Basic-auths /api/email, so a link built from NEXT_PUBLIC_APP_URL can
// challenge the recipient before this app records the opt-out.

import { unsubscribeLink } from "@/lib/unsubscribe-token";

export const COMPANY_NAME = "Full Stack Services LLC";

// Visible signature line. Deliberately a service-area tagline, NOT a street
// address — the legally required postal address lives in the footer below.
export const COMPANY_LOCATION_TAGLINE =
  "Serving the greater Phoenix metro area and beyond.";

// CAN-SPAM §7704(a)(5) requires a real physical postal address in every
// commercial message. A PO box is pending, so this is intentionally a
// placeholder and NOT a guess — an invented address is itself a violation.
// `mailingAddressConfigured()` gates every lead-facing send until it is set.
export const MAILING_ADDRESS_PLACEHOLDER = "[MAILING ADDRESS]";
export const COMPANY_MAILING_ADDRESS =
  process.env.COMPANY_MAILING_ADDRESS?.trim() || MAILING_ADDRESS_PLACEHOLDER;

// A street address ("535 E Southern Ave") or a PO box ("PO Box 1234"). Checking
// only for the placeholder was too weak: "Full Stack Services LLC, Mesa, AZ
// 85201" — a company name and a city with no deliverable address — passed
// happily, and a ZIP code alone does not satisfy CAN-SPAM's physical-address
// requirement. This demands a street number or a PO box.
const DELIVERABLE_ADDRESS = /(\bp\.?\s*o\.?\s*box\s*\d+)|(\b\d+\s+[A-Za-z])/i;

/** False while the postal address is missing, placeholder, or undeliverable. */
export function mailingAddressConfigured(): boolean {
  const a = COMPANY_MAILING_ADDRESS;
  return a !== MAILING_ADDRESS_PLACEHOLDER && DELIVERABLE_ADDRESS.test(a);
}

/** Reason string for a blocked send, or null when sending is permitted. */
export function sendBlockedReason(): string | null {
  if (mailingAddressConfigured()) return null;
  return COMPANY_MAILING_ADDRESS === MAILING_ADDRESS_PLACEHOLDER
    ? `CAN-SPAM: COMPANY_MAILING_ADDRESS is still ${MAILING_ADDRESS_PLACEHOLDER}. Set it before sending.`
    : `CAN-SPAM: COMPANY_MAILING_ADDRESS ("${COMPANY_MAILING_ADDRESS}") has no street address or PO box. A city and ZIP alone are not a valid physical postal address.`;
}

export const UNSUBSCRIBE_LINE = "Reply STOP to unsubscribe from future emails.";

/**
 * Absolute unsubscribe URL for a lead, or null when the id is missing.
 * The route still accepts legacy `lead_id` / `lead` links already in inboxes.
 */
export function unsubscribeUrl(leadId?: string | null, email?: string | null): string | null {
  if (!leadId) return null;
  try {
    return unsubscribeLink({ kind: "lead", id: String(leadId), email: email || undefined });
  } catch {
    return null;
  }
}

// HTML footer appended to every outbound email body.
export function footerHtml(leadId?: string | null, email?: string | null): string {
  const url = unsubscribeUrl(leadId, email);
  const optOut = url
    ? `<a href="${url}" style="color:#999;">Unsubscribe</a> from future emails.`
    : UNSUBSCRIBE_LINE;
  return `<hr style="border:none;border-top:1px solid #eee;margin:28px 0 12px;">
<p style="color:#999;font-size:12px;line-height:1.5;margin:0;">
${COMPANY_NAME}<br>${COMPANY_MAILING_ADDRESS}<br>${optOut}
</p>`;
}

// Plain-text footer for the copy-paste view.
export function footerText(leadId?: string | null, email?: string | null): string {
  const url = unsubscribeUrl(leadId, email);
  const optOut = url ? `Unsubscribe: ${url}` : UNSUBSCRIBE_LINE;
  return `${COMPANY_NAME}\n${COMPANY_MAILING_ADDRESS}\n${optOut}`;
}

export interface RenderedOutreachEmail {
  emailNum: number; // 1..3 (which touch in the sequence)
  subject: string;
  html: string; // full HTML email (used if/when actually sent)
  messageText: string; // editable message without the protected footer
  bodyText: string; // plain-text body incl. footer (for copy-paste)
  copyText: string; // "Subject: …\n\n<bodyText>" — the full copy-paste blob
}

/** CAN-SPAM requires the recipient's own name never be injected as markup. */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const SUBJECTS: Record<number, (company: string) => string> = {
  1: (company) => `Question about ${company}'s software`,
  2: (company) => `The subscription math for ${company}`,
  3: (company) => `Closing the loop`,
};

const PETER_SIGNATURE = [
  "Peter Quinn",
  "Owner, Full Stack Services LLC",
  "fullstackservicesllc.net",
];

function greetingName(ownerName: string, company: string): string {
  const raw = ownerName.trim();
  if (!raw || raw.toLowerCase() === "there" || raw.toLowerCase() === company.trim().toLowerCase()) return "there";
  if (/[{}<>@]|https?:|\b(n\/a|unknown|owner|test)\b/i.test(raw)) return "there";
  const first = raw.split(/\s+/)[0].replace(/[^A-Za-z'’-]/g, "");
  if (!/^[A-Za-z][A-Za-z'’-]{1,20}$/.test(first)) return "there";
  return first;
}

function usableDetail(value?: string | null): string | undefined {
  const text = (value || "").replace(/\s+/g, " ").trim();
  if (!text || /[{}]|<\w|\bundefined\b|\bnull\b/i.test(text)) return undefined;
  return text.length > 280 ? `${text.slice(0, 277)}...` : text;
}

function messageParagraphs(emailNum: number, ownerName: string, company: string, verifiedDetail?: string): string[] {
  // Kept deliberately short. 352 sends of the previous long-form "own vs rent
  // your software" copy produced zero replies of any kind. Length was not the
  // only cause (SPF was hard-failing), but abstract copy with a call booking as
  // the only call to action gives a cold reader nothing cheap to respond to.
  if (emailNum === 1) {
    if (verifiedDetail) return [
      `Hi ${ownerName},`,
      `Noticed this about ${company}: ${verifiedDetail}`,
      `That's what prompted me to reach out. I build one system that replaces the pile of separate subscriptions most operations run on — scheduling, invoicing, customer records — owned outright instead of rented every month.`,
      `Is that pile something you're dealing with right now?`,
      ...PETER_SIGNATURE,
    ];
    return [
      `Hi ${ownerName},`,
      `Quick question about ${company} — how many separate subscriptions does it take to run the day? Scheduling, invoicing, customer records, payments.`,
      `I build one system that replaces that stack, and the business owns it outright instead of renting it monthly forever.`,
      `Is the subscription pile worth a conversation?`,
      ...PETER_SIGNATURE,
    ];
  }

  if (emailNum === 2) {
    return [
      `Hi ${ownerName},`,
      `Following up on my note about ${company}'s software.`,
      `The simple version: add up what you pay every month for the tools that run the business. That number never stops, and you own none of it at the end.`,
      `Want me to send a one-page breakdown of what building it once instead would look like?`,
      ...PETER_SIGNATURE,
    ];
  }

  return [
    `Hi ${ownerName},`,
    `Last note from me — I'll leave you alone after this.`,
    `If owning the software that runs ${company} instead of renting it is ever worth a conversation, just reply and I'll pick it up from there.`,
    `Either way, good luck out there.`,
    ...PETER_SIGNATURE,
  ];
}

// Build the exact approved email for a lead's position in the sequence. The
// manual workspace and automated followup processor both use this renderer so
// the preview always matches the sent message.
export function renderOutreachEmail(opts: {
  businessName: string;
  emailSentCount: number;
  /** Lead id — required for the footer's one-click unsubscribe link. */
  leadId?: string | null;
  /** Lead's owner_name. Blank/missing renders the "there" fallback. */
  ownerName?: string | null;
  /** Recipient address, bound into the signed unsubscribe token. */
  email?: string | null;
  /** A source-verified company fact; omitted when research is not strong enough. */
  verifiedDetail?: string | null;
}): RenderedOutreachEmail {
  const company = (opts.businessName || "").trim() || "your business";
  const emailNum = Math.min((opts.emailSentCount || 0) + 1, 3);
  const ownerName = greetingName(opts.ownerName || "", company);

  const subject = SUBJECTS[emailNum](company);
  const paragraphs = messageParagraphs(emailNum, ownerName, company, usableDetail(opts.verifiedDetail));
  const html =
    `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color:#222; font-size:15px; line-height:1.6;">` +
    paragraphs.map((paragraph) => `<p style="margin:0 0 16px;">${esc(paragraph)}</p>`).join("") +
    footerHtml(opts.leadId, opts.email) +
    `</div>`;
  const bodyText = `${paragraphs.join("\n\n")}\n\n${footerText(opts.leadId, opts.email)}`;
  const copyText = `Subject: ${subject}\n\n${bodyText}`;

  return { emailNum, subject, html, messageText: paragraphs.join("\n\n"), bodyText, copyText };
}

export function renderEditedOutreachEmail(opts: {
  emailNum: number;
  subject: string;
  messageText: string;
  leadId: string;
  email?: string | null;
}): RenderedOutreachEmail {
  const subject = opts.subject.replace(/[\r\n]+/g, " ").trim();
  const messageText = opts.messageText.trim();
  const paragraphs = messageText.split(/\n\s*\n/).filter(Boolean);
  const html =
    `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color:#222; font-size:15px; line-height:1.6;">` +
    paragraphs.map((paragraph) => `<p style="margin:0 0 16px;">${esc(paragraph).replace(/\n/g, "<br>")}</p>`).join("") +
    footerHtml(opts.leadId, opts.email) +
    `</div>`;
  const bodyText = `${messageText}\n\n${footerText(opts.leadId, opts.email)}`;
  return {
    emailNum: opts.emailNum,
    subject,
    html,
    messageText,
    bodyText,
    copyText: `Subject: ${subject}\n\n${bodyText}`,
  };
}
