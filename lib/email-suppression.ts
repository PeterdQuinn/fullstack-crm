// One unsubscribe has to stop every future send to that address, in both
// pipelines. The route supplies the database calls; this decides which rows
// change so a unit test can prove it without Supabase.

export interface LeadSnap {
  id: string;
  email?: string | null;
  status?: string | null;
  opt_out?: boolean | null;
  status_before_suppression?: string | null;
}

export interface ProspectSnap {
  id: string;
  email?: string | null;
  stage?: string | null;
  opt_out?: boolean | null;
}

export interface UnsubscribeSubject {
  kind: "lead" | "prospect";
  id: string;
  email?: string | null;
}

export interface SuppressionIO {
  leadById(id: string): Promise<LeadSnap | null>;
  prospectById(id: string): Promise<ProspectSnap | null>;
  leadsByEmail(email: string): Promise<LeadSnap[]>;
  prospectsByEmail(email: string): Promise<ProspectSnap[]>;
  suppressLead(lead: LeadSnap): Promise<void>;
  suppressProspect(prospect: ProspectSnap): Promise<void>;
  remember(email: string): Promise<void>;
  cancelLeadWork(leadId: string): Promise<void>;
  cancelProspectWork(prospectId: string): Promise<void>;
  cancelQueuedMail(email: string): Promise<void>;
}

export function canonicalEmail(value?: string | null): string | null {
  const email = (value || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) return null;
  return email;
}

export function ilikeExact(email: string): string {
  return email.replace(/[\\%_]/g, "\\$&");
}

export type UnsubscribeResult =
  | { ok: true; email: string | null; leads: string[]; prospects: string[] }
  | { ok: false; error: string };

export async function performUnsubscribe(subject: UnsubscribeSubject, io: SuppressionIO): Promise<UnsubscribeResult> {
  try {
    const anchored = subject.kind === "lead"
      ? await io.leadById(subject.id)
      : await io.prospectById(subject.id);
    const email = canonicalEmail(subject.email) || canonicalEmail(anchored?.email);
    // A stale link whose row is gone and which carries no address has nothing
    // left to suppress. Database errors throw and become a retryable failure
    // below — they must not look like a completed opt-out.
    if (!anchored && !email) return { ok: true, email: null, leads: [], prospects: [] };

    const leads = email ? await io.leadsByEmail(email) : [];
    const prospects = email ? await io.prospectsByEmail(email) : [];
    if (anchored && subject.kind === "lead" && !leads.some((lead) => lead.id === anchored.id)) {
      leads.push(anchored as LeadSnap);
    }
    if (anchored && subject.kind === "prospect" && !prospects.some((prospect) => prospect.id === anchored.id)) {
      prospects.push(anchored as ProspectSnap);
    }

    if (email) await io.remember(email);
    for (const lead of leads) {
      await io.suppressLead(lead);
      await io.cancelLeadWork(lead.id);
    }
    for (const prospect of prospects) {
      await io.suppressProspect(prospect);
      await io.cancelProspectWork(prospect.id);
    }
    if (email) await io.cancelQueuedMail(email);
    return { ok: true, email, leads: leads.map((lead) => lead.id), prospects: prospects.map((prospect) => prospect.id) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
