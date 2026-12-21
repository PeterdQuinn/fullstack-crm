import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { randomUUID } from "node:crypto";
import { canonicalMailbox, mailboxSearch, mailboxSendBlock, DUPLICATE_MAILBOX_HOLD } from "@/lib/outreach-identity";
import { sendBlockedReason } from "@/lib/email-templates";
import { hasVerifiedContactBasis } from "@/lib/contact-basis";
import { hasVerifiedOperationalNeedForAutomaticOutreach } from "@/lib/acquisition-qualification";
import { canonicalEmail, ilikeExact } from "@/lib/email-suppression";
import {
  isColdMessageType, listUnsubscribeHeaders, outreachDailyCap, outreachFrom, outreachReplyTo,
  textPart, transactionalFrom, transactionalReplyTo, waitForColdGap,
} from "@/lib/mail-policy";

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const INELIGIBLE_RECIPIENT = "Recipient no longer eligible";
const UNSUBSCRIBED_RECIPIENT = "Recipient unsubscribed";

/** A normal automation skip only when the database already records this exact hold. */
export class PersistedEmailReviewHoldError extends Error {
  readonly idempotencyKey: string;
  readonly reason: string;

  constructor(idempotencyKey: string, reason: string) {
    super("Email held for owner review: " + reason);
    this.name = "PersistedEmailReviewHoldError";
    this.idempotencyKey = idempotencyKey;
    this.reason = reason;
  }
}

/** A normal automation skip only after ineligibility was saved to the outbox. */
export class PersistedEmailCancelledError extends Error {
  readonly idempotencyKey: string;

  constructor(idempotencyKey: string) {
    super("Email cancelled: " + INELIGIBLE_RECIPIENT);
    this.name = "PersistedEmailCancelledError";
    this.idempotencyKey = idempotencyKey;
  }
}

export function trackingForKey(key: string) {
  const match = /^crm-([0-9a-f-]{36})-(email-[123]|booking-link)$/.exec(key);
  return { lead_id: match?.[1] || null, message_type: match?.[2].replaceAll("-", "_") || "notification" };
}

/** null means the suppression list could not be read and the send must wait. */
async function addressSuppressed(recipient: string): Promise<boolean | null> {
  const email = canonicalEmail(recipient);
  if (!email) return true;
  const { data, error } = await db.from("email_suppressions").select("reason").eq("email", email).limit(1);
  // Migration 036 and a readable suppression table are release prerequisites.
  // Missing schema is uncertainty, not permission to contact an address.
  if (error || !Array.isArray(data)) return null;
  if (data.length > 0) return true;
  const peers = await db.from("leads").select("email,opt_out,complained,bounced,status").ilike("email", ilikeExact(email)).limit(21);
  if (peers.error || !Array.isArray(peers.data)) return null;
  if (peers.data.some((lead) => canonicalEmail(lead.email) === email &&
    (lead.opt_out || lead.complained || lead.bounced || ["Do Not Contact", "Bad Email"].includes(lead.status)))) return true;
  // Do not treat a truncated set as evidence that nobody opted out.
  return peers.data.length > 20 ? null : false;
}

async function finalize(id: string) {
  const { error } = await db.rpc("finalize_email_outbox", { p_id: id });
  if (error) throw new Error(`Email accepted; saved outbox will repair tracking: ${error.message}`);
}

async function deliver(item: any): Promise<{ id: string }> {
  if (item.status === "sent") {
    await finalize(item.id);
    return { id: item.provider_message_id };
  }
  // A held idempotency key stays held even if the lead data later changes.
  // Only an owner-reviewed outbox resolution may make it pending again.
  if (item.status === "needs_review") {
    if (item.error_message === DUPLICATE_MAILBOX_HOLD) {
      throw new PersistedEmailReviewHoldError(item.idempotency_key, item.error_message);
    }
    throw new Error("Email outbox requires owner review: " + (item.error_message || "unclassified hold"));
  }
  if (item.status === "cancelled") {
    if ([INELIGIBLE_RECIPIENT, UNSUBSCRIBED_RECIPIENT].includes(item.error_message)) {
      throw new PersistedEmailCancelledError(item.idempotency_key);
    }
    throw new Error("Email outbox was cancelled: " + (item.error_message || "unclassified cancellation"));
  }
  if (!process.env.RESEND_API_KEY) throw new Error("Email provider is not configured");
  if (item.lead_id || item.insurance_prospect_id) {
    const blocked = sendBlockedReason();
    if (blocked) throw new Error("Email blocked: " + blocked);
  }
  if (item.insurance_prospect_id) {
    // Same guarantee the lead branch below gives: a message saved minutes ago
    // must not go out to someone who has since replied, bounced or asked to be
    // left alone. Recovery can replay a row long after it was written.
    const { data: person, error } = await db.from("insurance_prospects")
      .select("email,stage,opt_out,bounced,complained,replied_at").eq("id", item.insurance_prospect_id).single();
    if (error) throw new Error(`Cannot verify saved insurance recipient: ${error.message}`);
    if (person.opt_out || person.complained || person.bounced || person.replied_at ||
        person.stage === "Do not contact" ||
        person.email?.trim().toLowerCase() !== item.recipient.toLowerCase()) {
      const { error: saveError } = await db.from("email_outbox")
        .update({ status: "cancelled", error_message: "Recipient no longer eligible" }).eq("id", item.id);
      if (saveError) throw new Error(saveError.message);
      throw new PersistedEmailCancelledError(item.idempotency_key);
    }
  }
  if (item.lead_id) {
    const { data: lead, error } = await db.from("leads")
      .select("email,status,opt_out,bounced,complained,archived_at,contact_basis,state,pain_point,tenant_id,lead_ai_summaries(lead_score,best_attack_angle),lead_internet_observations(signal,evidence_type,value,source_url,identity_score,match_reasons,corroboration_count)").eq("id", item.lead_id).single();
    if (error) throw new Error(`Cannot verify saved recipient: ${error.message}`);
    const cold = /^email_[123]$/.test(item.message_type);
    const firstTouch = item.message_type === "email_1";
    if (lead.opt_out || lead.bounced || lead.complained || lead.archived_at || lead.status === "Do Not Contact" ||
        lead.email?.toLowerCase() !== item.recipient.toLowerCase() ||
        (cold && !hasVerifiedContactBasis(lead.contact_basis)) ||
        (cold && !["Ready for Outreach", "Follow-Up Scheduled", "Email 1 Sent", "Email 2 Sent"].includes(lead.status))) {
      const { error: saveError } = await db.from("email_outbox").update({ status: "cancelled", error_message: "Recipient no longer eligible" }).eq("id", item.id);
      if (saveError) throw new Error(saveError.message);
      throw new PersistedEmailCancelledError(item.idempotency_key);
    }
    if (firstTouch && item.source !== "owner") {
      const { data: foundingTenantId, error: tenantError } = await db.rpc("founding_tenant_id");
      const summaries = Array.isArray(lead.lead_ai_summaries) ? lead.lead_ai_summaries : [lead.lead_ai_summaries].filter(Boolean);
      const summary = summaries[0];
      if (tenantError || !foundingTenantId || lead.tenant_id !== foundingTenantId || !["AZ", "ARIZONA"].includes(String(lead.state || "").trim().toUpperCase()) ||
          !summary || Number(summary.lead_score) < 20 || Number(summary.lead_score) === 50 ||
          !hasVerifiedOperationalNeedForAutomaticOutreach(lead, summary)) {
        const { error: saveError } = await db.from("email_outbox").update({ status: "cancelled", error_message: "First-touch recipient no longer meets the owner-authorized evidence policy" }).eq("id", item.id);
        if (saveError) throw new Error(`Could not persist outreach policy cancellation: ${saveError.message}`);
        throw new PersistedEmailCancelledError(item.idempotency_key);
      }
    }
  }
  if (item.lead_id) {
    const owner = await db.from("leads").select("tenant_id").eq("id", item.lead_id).single();
    if (owner.error || !owner.data?.tenant_id) throw new Error("Cannot verify recipient tenant");
    const peers = await db.from("leads").select("id,email,tenant_id,status,opt_out,bounced,complained")
      .eq("tenant_id", owner.data.tenant_id).ilike("email", mailboxSearch(item.recipient)).limit(101);
    if (peers.error || (peers.data || []).length > 100) throw new Error("Cannot safely resolve canonical mailbox");
    const matches = (peers.data || []).filter(p => canonicalMailbox(p.email) === canonicalMailbox(item.recipient));
    const history = matches.length ? await db.from("outreach_log")
      .select("direction,message_type,sent_at,provider_message_id,replied_at").eq("tenant_id", owner.data.tenant_id)
      .eq("channel", "email").in("lead_id", matches.map(p => p.id)).limit(1001) : {data:[],error:null};
    if (history.error || (history.data || []).length > 1000) throw new Error("Cannot verify canonical outreach history");
    const blocked = mailboxSendBlock(item.recipient, item.message_type, matches, history.data || []);
    if (blocked) {
      const saved = await db.from("email_outbox").update({status:"needs_review",error_message:blocked}).eq("id", item.id);
      if (saved.error) throw new Error("Could not persist mailbox review hold");
      if (blocked === DUPLICATE_MAILBOX_HOLD) {
        throw new PersistedEmailReviewHoldError(item.idempotency_key, blocked);
      }
      throw new Error("Email deferred: " + blocked);
    }
  }
  const cold = isColdMessageType(item.message_type);
  const suppressed = await addressSuppressed(item.recipient);
  if (suppressed === null) throw new Error("Cannot verify suppression list");
  if (suppressed) {
    const { error: saveError } = await db.from("email_outbox").update({ status: "cancelled", error_message: UNSUBSCRIBED_RECIPIENT }).eq("id", item.id);
    if (saveError) throw new Error(saveError.message);
    throw new PersistedEmailCancelledError(item.idempotency_key);
  }
  if (cold) {
    const sender = outreachFrom();
    const replyTo = outreachReplyTo();
    const sendLimit = outreachDailyCap();
    if (item.sender !== sender || item.reply_to !== replyTo || item.send_limit !== sendLimit) {
      const { error: identityError } = await db.from("email_outbox").update({
        sender, reply_to: replyTo, send_limit: sendLimit,
      }).eq("id", item.id);
      if (identityError) throw new Error(`Could not apply outreach sender: ${identityError.message}`);
    }
  }
  const { data, error } = await db.rpc("claim_email_outbox", { p_id: item.id });
  if (error) throw new Error(`Cannot reserve saved email: ${error.message}`);
  const claimed = data?.[0];
  if (!claimed) throw new Error("Email deferred: daily cap, active send, or delivery review required");
  try {
    if (cold) await waitForColdGap();
    const provider = new Resend(process.env.RESEND_API_KEY);
    const headers = listUnsubscribeHeaders(claimed.html);
    const result = await provider.emails.send({
      from: claimed.sender,
      to: claimed.recipient,
      subject: claimed.subject,
      html: claimed.html,
      text: textPart(claimed.html, claimed.body_text),
      replyTo: claimed.reply_to,
      ...(headers ? { headers } : {}),
    }, { idempotencyKey: claimed.idempotency_key });
    if (result.error || !result.data?.id) throw new Error(result.error?.message || "Provider returned no message ID");
    const { error: saveError } = await db.from("email_outbox").update({ status: "sent",
      provider_message_id: result.data.id, accepted_at: new Date().toISOString(), error_message: null }).eq("id", claimed.id);
    if (saveError) throw new Error(`Provider accepted email; outbox confirmation failed: ${saveError.message}`);
    await finalize(claimed.id);
    return { id: result.data.id };
  } catch (err) {
    // Keep the original payload and key. Recovery reuses them inside the
    // provider deduplication window; old ambiguous attempts require review.
    const { error: saveError } = await db.from("email_outbox").update({
      error_message: err instanceof Error ? err.message : String(err),
    }).eq("id", claimed.id);
    if (saveError) console.error("Could not save outbox error:", saveError.message);
    throw err;
  }
}

export async function sendSavedEmail(email: string, subject: string, html: string, replyTo?: string,
  idempotencyKey?: string, tracking?: { bodyText?: string; source?: "owner" | "automation"; limit?: number }) {
  const key = idempotencyKey || `crm-notification-${randomUUID()}`;
  const trackingFields = trackingForKey(key);
  const cold = isColdMessageType(trackingFields.message_type);
  // Ignore duplicates rather than replacing a payload that may already have
  // reached the provider. A retry must replay exactly what was saved first.
  const { error } = await db.from("email_outbox").upsert({
    idempotency_key: key, ...trackingFields, recipient: email,
    sender: cold ? outreachFrom() : transactionalFrom(),
    reply_to: replyTo || (cold ? outreachReplyTo() : transactionalReplyTo()), subject, html,
    body_text: tracking?.bodyText || textPart(html), source: tracking?.source || "automation",
    send_limit: cold ? outreachDailyCap() : (tracking?.limit || 40),
  }, { onConflict: "idempotency_key", ignoreDuplicates: true });
  if (error) throw new Error(`Email not sent: could not save outgoing message: ${error.message}`);
  const { data: item, error: readError } = await db.from("email_outbox").select("*").eq("idempotency_key", key).single();
  if (readError) throw new Error(`Email not sent: could not read saved message: ${readError.message}`);
  return deliver(item);
}

export async function recoverEmailOutbox() {
  const { data, error } = await db.from("email_outbox").select("*")
    .is("finalized_at", null).in("status", ["pending", "sending", "sent"])
    .order("created_at").limit(10);
  if (error) throw new Error(`Cannot load email recovery queue: ${error.message}`);
  const result = { recovered: 0, deferred: 0, errors: [] as string[] };
  for (const item of data || []) {
    if (item.status === "sending" && Date.parse(item.last_attempt_at) > Date.now() - 180000) { result.deferred++; continue; }
    try { await deliver(item); result.recovered++; }
    catch (err) {
      if (err instanceof PersistedEmailReviewHoldError || err instanceof PersistedEmailCancelledError) {
        result.deferred++;
      } else {
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push(item.id + ": " + message);
      }
    }
  }
  return result;
}
