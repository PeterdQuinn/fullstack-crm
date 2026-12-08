import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { logStatusChange } from "@/lib/audit";
import {
  canonicalEmail,
  ilikeExact,
  performUnsubscribe,
  type LeadSnap,
  type ProspectSnap,
  type SuppressionIO,
  type UnsubscribeSubject,
} from "@/lib/email-suppression";

function missingRelation(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message || "");
}

function fss(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal || AbortSignal.timeout(8000) }) },
  });
}

function insurance(): SupabaseClient | null {
  const url = process.env.INSURANCE_SUPABASE_URL;
  const key = process.env.INSURANCE_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal || AbortSignal.timeout(8000) }) },
  });
}

async function rememberOn(db: SupabaseClient, email: string): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await db.from("email_suppressions").upsert({
    email,
    reason: "unsubscribe",
    source: "recipient",
    updated_at: now,
  }, { onConflict: "email" });
  if (error && !missingRelation(error)) throw new Error(`Suppression list: ${error.message}`);
}

async function leadsMatching(db: SupabaseClient, email: string): Promise<LeadSnap[]> {
  const { data, error } = await db.from("leads")
    .select("id, email, status, opt_out, status_before_suppression")
    .ilike("email", ilikeExact(email))
    .limit(50);
  if (error) throw new Error(`Lead lookup: ${error.message}`);
  return (data || []).filter((lead) => canonicalEmail(lead.email) === email);
}

async function prospectsMatching(db: SupabaseClient, email: string): Promise<ProspectSnap[]> {
  const { data, error } = await db.from("insurance_prospects")
    .select("id, email, stage, opt_out")
    .ilike("email", ilikeExact(email))
    .limit(50);
  if (error) {
    if (missingRelation(error)) return [];
    throw new Error(`Prospect lookup: ${error.message}`);
  }
  return (data || []).filter((prospect) => canonicalEmail(prospect.email) === email);
}

export function suppressionIO(): SuppressionIO {
  const primary = fss();
  const other = insurance();
  const sameDatabase = Boolean(other) && process.env.INSURANCE_SUPABASE_URL === process.env.NEXT_PUBLIC_SUPABASE_URL;

  return {
    async leadById(id) {
      const { data, error } = await primary.from("leads")
        .select("id, email, status, opt_out, status_before_suppression")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error(`Lead lookup: ${error.message}`);
      return data;
    },
    async prospectById(id) {
      const db = other || primary;
      const { data, error } = await db.from("insurance_prospects")
        .select("id, email, stage, opt_out")
        .eq("id", id)
        .maybeSingle();
      if (error) {
        if (missingRelation(error)) return null;
        throw new Error(`Prospect lookup: ${error.message}`);
      }
      return data;
    },
    async leadsByEmail(email) {
      return leadsMatching(primary, email);
    },
    async prospectsByEmail(email) {
      const rows = await prospectsMatching(other || primary, email);
      if (other && !sameDatabase) {
        const also = await prospectsMatching(primary, email);
        for (const prospect of also) {
          if (!rows.some((row) => row.id === prospect.id)) rows.push(prospect);
        }
      }
      return rows;
    },
    async suppressLead(lead) {
      if (lead.opt_out && lead.status === "Do Not Contact") return;
      const { error } = await primary.from("leads").update({
        opt_out: true,
        status: "Do Not Contact",
        status_before_suppression: lead.status_before_suppression || lead.status || null,
        updated_at: new Date().toISOString(),
      }).eq("id", lead.id);
      if (error) throw new Error(`Lead suppression: ${error.message}`);
      await logStatusChange({
        leadId: lead.id,
        from: lead.status ?? null,
        to: "Do Not Contact",
        source: "automation",
        reason: "Unsubscribed from an email",
      });
    },
    async suppressProspect(prospect) {
      const db = other || primary;
      if (prospect.opt_out && prospect.stage === "Do not contact") return;
      const now = new Date().toISOString();
      const { error } = await db.from("insurance_prospects").update({
        opt_out: true,
        stage: "Do not contact",
        suppression_reason: "unsubscribed from an email",
        suppressed_at: now,
        updated_at: now,
      }).eq("id", prospect.id);
      if (error) {
        if (missingRelation(error)) return;
        throw new Error(`Prospect suppression: ${error.message}`);
      }
    },
    async remember(email) {
      await rememberOn(primary, email);
      if (other && !sameDatabase) await rememberOn(other, email);
    },
    async cancelLeadWork(leadId) {
      const now = new Date().toISOString();
      const { error } = await primary.from("follow_up_tasks").update({
        status: "cancelled",
        completed_at: now,
        notes: "Cancelled because contact unsubscribed",
      }).eq("lead_id", leadId).eq("status", "pending");
      if (error) throw new Error(`Follow-up cancellation: ${error.message}`);
    },
    async cancelProspectWork(prospectId) {
      const db = other || primary;
      const now = new Date().toISOString();
      const { error } = await db.from("insurance_tasks").update({
        status: "cancelled",
        completed_at: now,
        notes: "Cancelled: unsubscribed",
      }).eq("prospect_id", prospectId).eq("status", "pending");
      if (error && !missingRelation(error)) throw new Error(`Prospect task cancellation: ${error.message}`);
    },
    async cancelQueuedMail(email) {
      const patch = { status: "cancelled", error_message: "Recipient unsubscribed" };
      const { error } = await primary.from("email_outbox").update(patch)
        .ilike("recipient", ilikeExact(email))
        .in("status", ["pending", "sending"]);
      if (error && !missingRelation(error)) throw new Error(`Outbox cancellation: ${error.message}`);
      const secondary = other && !sameDatabase ? other : null;
      if (!secondary) return;
      const insuranceCancel = await secondary.from("insurance_email_outbox").update(patch)
        .ilike("recipient", ilikeExact(email))
        .in("status", ["pending", "sending", "queued"]);
      if (insuranceCancel.error && !missingRelation(insuranceCancel.error)) {
        throw new Error(`Insurance outbox cancellation: ${insuranceCancel.error.message}`);
      }
    },
  };
}

export async function applyUnsubscribe(subject: UnsubscribeSubject) {
  return performUnsubscribe(subject, suppressionIO());
}

/** Address-level memory for complaints and imports. Missing table is not fatal. */
export async function rememberSuppressedEmail(email: string | null | undefined, reason = "unsubscribe"): Promise<void> {
  const canonical = canonicalEmail(email);
  if (!canonical) return;
  const now = new Date().toISOString();
  const row = { email: canonical, reason, source: reason, updated_at: now };
  const primary = fss();
  const first = await primary.from("email_suppressions").upsert(row, { onConflict: "email" });
  if (first.error && !missingRelation(first.error)) throw new Error(first.error.message);
  const other = insurance();
  if (other && process.env.INSURANCE_SUPABASE_URL !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
    const second = await other.from("email_suppressions").upsert(row, { onConflict: "email" });
    if (second.error && !missingRelation(second.error)) throw new Error(second.error.message);
  }
}
