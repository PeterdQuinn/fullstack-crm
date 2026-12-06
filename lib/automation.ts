import { createClient } from "@supabase/supabase-js";
import { scoreLead } from "@/lib/ai-scoring";
import { sendEmail } from "@/lib/resend";
import { getSourcedOperationalEvidence, hasVerifiedOperationalNeedForAutomaticOutreach } from "@/lib/acquisition-qualification";
import { PersistedEmailCancelledError, PersistedEmailReviewHoldError } from "@/lib/email-outbox";
import { renderOutreachEmail, sendBlockedReason } from "@/lib/email-templates";
import { marketApproved } from "@/lib/outreach-markets";
import { nextFollowUpAt } from "@/lib/email-sequence";
import { logStatusChange } from "@/lib/audit";
import { phoenixDayStartIso } from "@/lib/lead-stats";
import { checkMailability } from "@/lib/email-validation";
import { FALLBACK_SCORE, SCORE_KEEP_THRESHOLD, SCORE_SEND_THRESHOLD, scoreAllowsSend } from "@/lib/score-thresholds";
import { hasVerifiedContactBasis } from "@/lib/contact-basis";
import { serverAppOrigin } from "@/lib/server-app-origin";

// Shared automation-pipeline logic, callable in-process (from the cron) or via
// the /api/admin/automation-pipeline HTTP route (from the UI). Running it
// in-process is what lets the daily cron work: the pipeline lives under
// /api/admin, which is now behind Basic Auth, so a self-HTTP call would 401.

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// Kept small so the whole cron (all three phases) completes inside the
// Hobby-tier ~60s function limit. Each scrape is a headless-browser call that
// can take several seconds, so the batch is tiny and every call is bounded by
// SCRAPE_TIMEOUT_MS. The 107-lead backlog is worked down over daily runs.
const SCRAPE_BATCH = 3;
const SCRAPE_TIMEOUT_MS = 9000;
// Leads scored per run — kept small (2–3) so a full batch (each an AI call plus
// a possible enrichment scrape) finishes well inside the ~60s function limit.
// Batches of 10 reliably 504'd; 3 completes with headroom.
// A single lead keeps sequential scrape + hosted-model inference safely below
// the platform deadline; each cron invocation is a durable checkpoint.
const SCORE_BATCH = 1;
// Max emails per run. Sends fewer if fewer qualify — never forces a number.
// 3 scheduled runs a day x 15 = 45, so DAILY_SEND_CAP is the real governor.
// At 10 the per-run cap silently capped the day at 30 and the daily cap never bound.
const SEND_CAP_PER_RUN = 15;
// Hard ceiling on outbound emails per Phoenix calendar day, counted from
// outreach_log rather than tracked in memory. A per-RUN cap alone is not a
// daily limit: automation is scheduled every 30 minutes, so a per-run cap of 12
// would still allow 12 x 48 = 576 sends/day. Counting what has already gone out
// today makes the limit hold no matter how often the cron fires, how many runs
// overlap, or how many times someone triggers it by hand.
// Env-overridable so a new sending domain can be warmed up slowly (start ~10/day
// and ramp) instead of opening at full volume on cold reputation.
export const DAILY_SEND_CAP = Math.max(1, Number(process.env.DAILY_SEND_CAP) || 40);
// A lead must have all of these (non-null, non-empty) to be scored. City/state
// and other fields (socials, employees, founded_year, ...) may stay null.
const REQUIRED_FIELDS = ["business_name", "email", "phone"] as const;
// Real (non-fallback) scores strictly below SCORE_KEEP_THRESHOLD are retired.
// The bar sits at 20, not 50: the 50 bar retired every lead the model scored in
// the 20-49 band and mailed only the top slice, while the real constraint on
// this pipeline is how many leads have a usable email address at all.
// SCORE_SEND_THRESHOLD is the same number — a kept lead is a mailable lead —
// with the exact fallback 50 still excluded (see lib/score-thresholds.ts).


// Only these statuses are eligible for an automated outreach email. A lead that
// has replied, been sent a booking link, booked, or reached a terminal state
// must never receive another cold touch from the send phase.
const SENDABLE_STATUSES = ["Ready for Outreach", "Follow-Up Scheduled"] as const;

/** The generic discovery default is not contact-source evidence. */
async function recordOutreachCheck(leadId: string, reason: string | null): Promise<void> {
  const { error } = await supabase.from("leads").update({
    last_outreach_skip_reason: reason,
    last_outreach_checked_at: new Date().toISOString(),
  }).eq("id", leadId);
  if (error) console.error(`Could not persist outreach eligibility for lead ${leadId}: ${error.message}`);
}

type EmailedLead = { business_name: string; email: string; city: string | null; state: string | null };

export type PhaseResult =
  | { phase: "scrape"; considered: number; enriched: number; fieldsFound: number }
  | {
      phase: "score";
      considered: number;
      scored: number;
      kept: number;
      automaticallyQualified: number;
      deleted: number;
      fallback: number;
      incompleteDeleted: number;
      incompleteHeld: number;
      enriched: number;
      /** "archive" (default, reversible) or "delete" (ALLOW_LEAD_DELETION=true). */
      retirementMode: "archive" | "delete";
    }
  | { phase: "send"; eligible: number; sent: number; skipped: number; heldForReview?: number; heldForQualification?: number; skipReasons: Record<string, number>; emailed: EmailedLead[] };

// Hard deletion is opt-in and OFF unless ALLOW_LEAD_DELETION is exactly "true".
// Anything else — unset, "false", "1", "yes" — archives. Fail-safe by design:
// a typo in the env var must never escalate to destroying rows.
const hardDeleteEnabled = () => process.env.ALLOW_LEAD_DELETION === "true";

/**
 * Retire a lead from the pipeline.
 *
 * Archives by default (reversible, keeps the audit trail); hard-deletes only
 * when ALLOW_LEAD_DELETION=true. Errors are logged, never thrown — retiring one
 * lead must not abort the rest of the batch.
 */
async function retireLead(id: string, reason: string): Promise<void> {
  if (hardDeleteEnabled()) {
    const { error } = await supabase.from("leads").delete().eq("id", id);
    if (error) console.error(`Hard delete failed for lead ${id}: ${error.message}`);
    else console.warn(`Lead ${id} HARD DELETED (ALLOW_LEAD_DELETION=true) — ${reason}`);
    return;
  }

  const { error } = await supabase
    .from("leads")
    .update({
      archived_at: new Date().toISOString(),
      archive_reason: reason,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (error) console.error(`Archive failed for lead ${id}: ${error.message}`);
  else console.log(`Lead ${id} archived — ${reason}`);
}

async function scrapeLeadData(lead: any) {
  // Bound every scrape so a single slow/hanging browser launch can't consume
  // the whole cron's 60s budget.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SCRAPE_TIMEOUT_MS);
  try {
    const res = await fetch(
      `${serverAppOrigin()}/api/scrape-phone`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.CRON_SECRET}` },
        body: JSON.stringify({
          website: lead.website || undefined,
          business_name: lead.business_name,
          city: lead.city || "",
        }),
        signal: controller.signal,
      }
    );
    return await res.json();
  } catch (error) {
    console.error(`Scrape failed/timed out for ${lead.business_name}:`, error);
    return {};
  } finally {
    clearTimeout(timer);
  }
}

export async function runAutomationPhase(phase: string): Promise<PhaseResult> {
  // PHASE 1: SCRAPE — enrich existing leads missing critical data.
  if (phase === "scrape") {
    const { data: leadsToScrape } = await supabase
      .from("leads")
      .select("*")
      .or("email.is.null,phone.is.null,owner_name.is.null")
      .is("archived_at", null)
      .limit(SCRAPE_BATCH);

    let enriched = 0;
    let fieldsFound = 0;

    for (const lead of leadsToScrape || []) {
      const scrapedData = await scrapeLeadData(lead);
      const updates: any = {};

      if (scrapedData.email && !lead.email) updates.email = scrapedData.email;
      if (scrapedData.phone && !lead.phone) updates.phone = scrapedData.phone;
      if (scrapedData.owner && !lead.owner_name) updates.owner_name = scrapedData.owner;
      if (scrapedData.current_software && !lead.current_software)
        updates.current_software = scrapedData.current_software;
      if (scrapedData.description && !lead.short_description)
        updates.short_description = scrapedData.description;
      if (scrapedData.technologies && !lead.technologies)
        updates.technologies = scrapedData.technologies;

      if (Object.keys(updates).length > 0) {
        await supabase.from("leads").update(updates).eq("id", lead.id);
        enriched++;
        fieldsFound += Object.keys(updates).length;
      }
    }

    return { phase: "scrape", considered: (leadsToScrape || []).length, enriched, fieldsFound };
  }

  // PHASE 2: SCORE — enforce data completeness, then AI-score.
  if (phase === "score") {
    const { data: foundingTenantId, error: tenantError } = await supabase.rpc("founding_tenant_id");
    if (tenantError || !foundingTenantId) throw new Error("Could not resolve the Full Stack CRM tenant; refusing cross-tenant scoring");
    // Target UNSCORED leads directly. Pull the set of already-scored lead ids
    // first, then over-fetch the oldest leads and filter those out. Without this
    // anti-join, an unordered page can come back all-scored and the phase
    // no-ops forever, never reaching the unscored backlog.
    const { data: scoredRows } = await supabase
      .from("lead_ai_summaries")
      .select("lead_id");
    const scoredIds = new Set((scoredRows || []).map((r) => r.lead_id));

    const { data: pool } = await supabase
      .from("leads")
      .select("id, business_name, email, phone, city, state, website, owner_name, short_description, industry, niche, current_software, technologies, contact_basis, created_at, outreach_priority, status")
      .eq("tenant_id", foundingTenantId)
      .is("archived_at", null)
      .eq("opt_out", false).eq("bounced", false).eq("complained", false)
      .in("status", ["New", "Needs Data", "Ready for Outreach"])
      .order("outreach_priority", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(SCORE_BATCH * 40);
    const candidates = (pool || [])
      .filter((l) => !scoredIds.has(l.id))
      .slice(0, SCORE_BATCH * 5);

    let considered = 0;
    let scored = 0;
    let kept = 0;
    let automaticallyQualified = 0;
    let fallback = 0;
    let enriched = 0;

    // A low real score is archived only after the loop completes. Missing
    // contact fields are held as Needs Data and never retire a prospect.
    let incompleteHeld = 0;
    const belowThresholdToDelete: string[] = []; // real provider scored them under the bar

    const isBlank = (v: any) => v === null || v === undefined || String(v).trim() === "";

    for (const lead of candidates || []) {
      if (considered >= SCORE_BATCH) break;
      try {
        const { data: existing } = await supabase
          .from("lead_ai_summaries")
          .select("id")
          .eq("lead_id", lead.id)
          .single();
        if (existing) continue; // already scored

        considered++;

        // --- Data-completeness gate (item 5) ---
        // Required fields must all be present. Missing ones get ONE targeted,
        // cheap enrichment attempt; if still missing, retain the lead in Needs
        // Data for future enrichment.
        let missing = REQUIRED_FIELDS.filter((f) => isBlank((lead as any)[f]));
        if (missing.length > 0) {
          // The only cheap scraper path (scrape-phone) can fill email/phone and
          // needs a business_name to search. A lead missing business_name has
          // no scraper path and can't be enriched.
          const scrapeable = !isBlank(lead.business_name) && missing.some((f) => f === "email" || f === "phone");
          if (scrapeable) {
            const scraped = await scrapeLeadData(lead); // one bounded attempt, no LLM
            const updates: any = {};
            if (isBlank(lead.email) && scraped.email) { updates.email = scraped.email; lead.email = scraped.email; }
            if (isBlank(lead.phone) && scraped.phone) { updates.phone = scraped.phone; lead.phone = scraped.phone; }
            if (Object.keys(updates).length > 0) {
              await supabase.from("leads").update(updates).eq("id", lead.id);
              enriched++;
            }
            missing = REQUIRED_FIELDS.filter((f) => isBlank((lead as any)[f]));
          }

          if (missing.length > 0) {
            // Missing contact data is a recoverable hold, never a reason to
            // archive or delete a legitimate prospect.
            const { error: holdError } = await supabase.from("leads").update({
              status: "Needs Data",
              last_outreach_skip_reason: missing.includes("email") ? "missing_email" : "missing_phone",
              last_outreach_checked_at: new Date().toISOString(),
            }).eq("id", lead.id);
            if (holdError) throw holdError;
            incompleteHeld++;
            continue;
          }
        }

        // --- Scoring ---
        // Pass the id so scoreLead re-reads the full row (phone, website,
        // ratings, socials, ...) instead of scoring the six fields we happen
        // to have selected above.
        const summary = await scoreLead({
          id: lead.id,
          business_name: lead.business_name,
          owner_name: lead.owner_name,
          industry: lead.industry,
          current_software: lead.current_software,
          technologies: lead.technologies,
          short_description: lead.short_description,
        });

        // "fallback" means EVERY AI provider failed and lead_score is a
        // placeholder (50), not a real judgment. Missing/unknown provider is
        // treated as fallback too, so we never delete on an uncertain score.
        const isFallback = (summary.provider || "fallback") === "fallback";
        if (isFallback) {
          // Leave the lead completely as-is: no summary persisted, no status
          // change, no delete. Re-scored next run once a provider recovers.
          fallback++;
          continue;
        }

        const score = summary.lead_score || 0;
        scored++;

        const { error: summaryError } = await supabase.from("lead_ai_summaries").upsert({
          lead_id: lead.id,
          main_pain_point: summary.main_pain_point,
          best_attack_angle: summary.best_attack_angle,
          recommended_first_message: summary.recommended_first_message,
          recommended_follow_up: summary.recommended_follow_up,
          lead_score: score,
          confidence_level: summary.confidence_level,
          missing_data_needed: summary.missing_data_needed,
        });
        if (summaryError) throw summaryError;

        if (score >= SCORE_KEEP_THRESHOLD) {
          kept++;
          const { data: leadData } = await supabase
            .from("leads")
            .select("status,email,contact_basis,opt_out,bounced,complained,archived_at")
            .eq("id", lead.id)
            .single();
          if (leadData && ["New", "Needs Data", "Scored"].includes(leadData.status)) {
            const contactReady = !!leadData.email && hasVerifiedContactBasis(leadData.contact_basis) && !leadData.opt_out && !leadData.bounced && !leadData.complained && !leadData.archived_at;
            // Scoring never itself grants send permission. The RPC applies the
            // owner's unattended policy atomically against current DB evidence.
            const nextStatus = contactReady ? "Scored" : "Needs Data";
            const { error: statusError } = await supabase.from("leads").update({ status: nextStatus, outreach_priority: false }).eq("id", lead.id);
            if (statusError) throw statusError;
            if (leadData.status !== nextStatus) {
              await logStatusChange({ leadId: lead.id, from: leadData.status ?? null, to: nextStatus, source: "automation", reason: "Score saved; unattended qualification is evaluated against verified evidence" });
            }
            if (contactReady) {
              const { data: authorized, error: authorizeError } = await supabase.rpc("authorize_automated_outreach", { p_lead_id: lead.id });
              if (authorizeError) throw authorizeError;
              if (authorized === true) automaticallyQualified++;
            } else {
              await recordOutreachCheck(lead.id, !leadData.email ? "missing_email" : "contact_basis_unverified");
              await logStatusChange({ leadId: lead.id, from: leadData.status ?? null, to: nextStatus, source: "automation", reason: "Score retained; outreach contact eligibility is incomplete" });
            }
          }
        } else {
          // A REAL provider judged this lead below the bar (item 4). Defer the
          // delete to the post-loop block so a later timeout can't leave the
          // run half-deleted.
          belowThresholdToDelete.push(lead.id);
        }
      } catch (error) {
        console.error(`Error scoring ${lead.business_name}:`, error);
      }
    }

    // --- Retirement block: reached ONLY if the scoring loop completed. ---
    // DEFAULT IS ARCHIVE, NOT DELETE. `delete` on leads cascades to call_logs,
    // lead_notes, appointments, outreach_log, lead_ai_summaries, lead_socials
    // and status_audit_log — so a hard delete also destroys the audit trail
    // that would explain it, with no undo. Archived rows are stamped and
    // filtered out of every candidate query instead, which is operationally
    // identical for the pipeline and fully reversible.
    const incompleteDeleted = 0;
    let deleted = 0;
    for (const id of belowThresholdToDelete) {
      await retireLead(id, `below threshold: real score < ${SCORE_KEEP_THRESHOLD}`);
      deleted++;
    }

    return {
      phase: "score",
      considered,
      scored,
      kept,
      automaticallyQualified,
      // `deleted` / `incompleteDeleted` are RETIREMENT counts. Under the default
      // archive mode nothing is destroyed — the names are kept so existing
      // consumers of this payload keep working; retirementMode says which
      // actually happened.
      deleted,
      fallback,
      incompleteDeleted,
      incompleteHeld,
      enriched,
      retirementMode: hardDeleteEnabled() ? "delete" : "archive",
    };
  }

  // PHASE 3: SEND — email high-score leads, up to SEND_CAP_PER_RUN per run.
  if (phase === "send") {
    // Hard stop: never mail a lead while the CAN-SPAM postal address is still
    // the placeholder. This is a legal requirement, not a formatting detail.
    const blocked = sendBlockedReason();
    if (blocked) {
      console.error(blocked);
      return { phase, sent: 0, skipped: 0, emailed: [], blocked } as any;
    }
    // Per-run cap only (item 3): fetch at most SEND_CAP_PER_RUN candidates and
    // send however many qualify — no per-day tracking, no forced count.
    // Candidate query, shared by both passes below. `email` is required here,
    // so phone-only leads are never even considered for a send.
    const candidates = (limit: number, tenantId: string) => {
      const q = supabase
        .from("leads")
        .select(
          "id, business_name, email, contact_basis, city, state, status, owner_name, industry, niche, email_sent_count, pain_point, lead_ai_summaries!inner(recommended_first_message, recommended_follow_up, lead_score, main_pain_point, best_attack_angle), lead_internet_observations(*)"
        )
        .eq("opt_out", false)
        .eq("bounced", false)
        .eq("complained", false)
        .not("email", "is", null)
        .neq("email", "")
        .lt("email_sent_count", 3)
        // Status gate: without this, a lead sitting at "Booking Link Sent" or
        // "Booked" with email_sent_count < 3 would be handed another COLD email,
        // directly contradicting the reply automation that just moved it there.
        .in("status", SENDABLE_STATUSES as unknown as string[])
        .gte("lead_ai_summaries.lead_score", SCORE_SEND_THRESHOLD)
        .neq("lead_ai_summaries.lead_score", FALLBACK_SCORE)
        .is("archived_at", null)
        .eq("tenant_id", tenantId);
      // The market gate is applied in JS, not here: approved markets can sit in
      // either `industry` or `niche` (discovery fills only `niche` for some
      // sources) and PostgREST's `in.` is case-sensitive, so "Landscaping" would
      // slip past a filter written for "landscaping". Over-fetch and narrow
      // below, where `marketApproved` does a case-insensitive check on both.
      return q.limit(limit);
    };

    // Daily cap, counted from the database so it survives restarts, overlapping
    // runs and manual triggers. Every outbound email row written today counts,
    // including ones that later bounced — the domain saw the send either way.
    const dayStart = phoenixDayStartIso();
    const { count: sentToday, error: countErr } = await supabase
      .from("outreach_log")
      .select("id", { count: "exact", head: true })
      .eq("channel", "email")
      .eq("direction", "outbound")
      .gte("sent_at", dayStart);

    // Fail CLOSED: if the count can't be read we cannot prove we're under the
    // cap, and guessing risks torching the domain. Skip the run instead.
    if (countErr) {
      console.error("Daily send cap: count failed, skipping run —", countErr.message);
      return { phase, sent: 0, skipped: 0, emailed: [], blocked: countErr.message } as any;
    }

    const alreadySent = sentToday || 0;
    const remainingToday = DAILY_SEND_CAP - alreadySent;
    if (remainingToday <= 0) {
      console.log(`Daily send cap reached: ${alreadySent}/${DAILY_SEND_CAP} since ${dayStart}`);
      return { phase, sent: 0, skipped: 0, emailed: [], cappedAt: DAILY_SEND_CAP, sentToday: alreadySent } as any;
    }

    // APPROVED MARKETS ONLY (lib/outreach-markets.ts). This used to be pinned to
    // HVAC because the touch-1 copy opened "most HVAC shops are paying $300–500
    // a month". Commit 11a356d replaced that with copy that never names a trade,
    // so the allowlist now covers every market the current sequence reads
    // correctly for. It is still an allowlist: a lead whose market is unset or
    // unapproved is skipped, never mailed generic copy by accident.
    const fetchLimit = Math.min(SEND_CAP_PER_RUN, remainingToday);
    // Over-fetch so the in-JS market filter still has `fetchLimit` to work with.
    const { data: savedTargets, error: targetsError } = await supabase.from("automation_settings").select("niches").eq("id", "owner").single();
    if (targetsError) throw new Error(`Cannot read saved targeting: ${targetsError.message}`);
    const niches = new Set(savedTargets.niches.map((n: string) => n.toLowerCase()));
    const { data: foundingTenantId, error: tenantError } = await supabase.rpc("founding_tenant_id");
    if (tenantError || !foundingTenantId) throw new Error("Could not resolve the Full Stack CRM tenant; refusing cross-tenant outreach");
    const { data: pool, error: poolError } = await candidates(1000, foundingTenantId);
    if (poolError) throw new Error(`Cannot read outreach candidates: ${poolError.message}`);
    // Send to leads we have verified evidence about first. Those get the
    // personalised touch-1 opener instead of the generic one, so the scarce
    // daily send budget goes to the emails most likely to earn a reply.
    const evidence = (l: any) => (l.lead_internet_observations || []).length > 0 ? 0 : 1;
    const score = (l: any) => -(l.lead_ai_summaries?.[0]?.lead_score ?? l.lead_ai_summaries?.lead_score ?? 0);
    const leads = (pool || []).filter(marketApproved)
      .filter(l => ["az", "arizona"].includes(String(l.state || "").trim().toLowerCase()))
      .filter(l => niches.has((l.industry || l.niche || "").trim().toLowerCase()))
      .sort((a, b) => evidence(a) - evidence(b) || score(a) - score(b))
      .slice(0, fetchLimit);

    let sent = 0;
    let skipped = 0;
    let heldForReview = 0;
    let heldForQualification = 0;
    const skipReasons: Record<string, number> = {};
    const recordSkip = async (leadId: string, reason: string) => {
      await recordOutreachCheck(leadId, reason);
      skipReasons[reason] = (skipReasons[reason] || 0) + 1;
    };
    const emailed: EmailedLead[] = [];

    for (const lead of leads || []) {
      // Second line of defence: two runs overlapping could each read the same
      // count before either writes. Stop the moment this run's own sends would
      // cross the remaining allowance.
      if (sent >= remainingToday) {
        console.log(`Daily send cap hit mid-run at ${alreadySent + sent}/${DAILY_SEND_CAP}`);
        break;
      }

      const summary = Array.isArray(lead.lead_ai_summaries)
        ? lead.lead_ai_summaries[0]
        : lead.lead_ai_summaries;
      const score = summary?.lead_score || 0;

      if (!scoreAllowsSend(score) || !lead.email) {
        await recordSkip(lead.id, !lead.email ? "missing_email" : "score_not_sendable");
        skipped++;
        continue;
      }

      if (!hasVerifiedContactBasis(lead.contact_basis)) {
        await recordSkip(lead.id, "contact_basis_unverified");
        skipped++;
        continue;
      }

      if (!(lead.email_sent_count > 0) && !hasVerifiedOperationalNeedForAutomaticOutreach(lead, summary)) {
        await recordSkip(lead.id, "corroborated_verified_operational_evidence_required");
        heldForQualification++;
        skipped++;
        continue;
      }

      // Never mail an address the scraper invented. A 20% bounce rate on the
      // first live batch traced entirely to fabricated addresses (`@2x.png`
      // image refs, Sentry hosts, percent-encoded fragments). Mark them so the
      // lead is excluded permanently rather than retried next run.
      const mailability = await checkMailability(lead.email);

      // A resolver blip must not condemn a lead: skip this run and retry next.
      if (!mailability.ok && mailability.transient) {
        console.warn(`Deferring ${lead.business_name}: ${lead.email} — ${mailability.reason}`);
        await recordSkip(lead.id, "mailbox_check_temporarily_unavailable");
        skipped++;
        continue;
      }

      if (!mailability.ok) {
        console.warn(`Skipping ${lead.business_name}: ${lead.email} — ${mailability.reason}`);
        await supabase.from("leads")
          .update({ status: "Bad Email", updated_at: new Date().toISOString(),
            suppression_kind: "address", suppression_reason: mailability.reason,
            suppressed_at: new Date().toISOString() })
          .eq("id", lead.id);
        await logStatusChange({ leadId: lead.id, from: (lead as any).status ?? null, to: "Bad Email", source: "automation", reason: mailability.reason });
        await recordSkip(lead.id, "invalid_email_address");
        skipped++;
        continue;
      }

      // Persist a repaired address so what we mail matches what the CRM shows.
      if (mailability.email !== lead.email) {
        await supabase.from("leads")
          .update({ email: mailability.email, updated_at: new Date().toISOString() })
          .eq("id", lead.id);
        lead.email = mailability.email;
      }

      const emailNum = (lead.email_sent_count || 0) + 1;
      if (emailNum > 3) {
        await recordSkip(lead.id, "per_lead_send_limit_reached");
        skipped++;
        continue;
      }

      // Shared renderer — identical output to the manual Email Queue view.
      const rendered = renderOutreachEmail({
        leadId: lead.id,
        businessName: lead.business_name,
        ownerName: (lead as any).owner_name,
        emailSentCount: lead.email_sent_count || 0,
        verifiedDetail: getSourcedOperationalEvidence(lead, summary)[0]?.value,
      });
      const { subject, html, bodyText } = rendered;

      try {
        const result = await sendEmail(
          lead.email,
          subject,
          html,
          undefined,
          `crm-${lead.id}-email-${emailNum}`,
          { bodyText }
        );
        // The outbox transaction saves the log, lead progress and next task.
        sent++;
        await recordOutreachCheck(lead.id, null);
        // item 6: record exactly who was emailed and where.
        emailed.push({
          business_name: lead.business_name,
          email: lead.email,
          city: lead.city ?? null,
          state: lead.state ?? null,
        });
      } catch (err) {
        if (err instanceof PersistedEmailReviewHoldError) {
          await recordSkip(lead.id, "outbox_review_hold");
          heldForReview++;
          skipped++;
          continue;
        }
        if (err instanceof PersistedEmailCancelledError) {
          await recordSkip(lead.id, "outbox_cancelled_by_suppression_or_duplicate");
          skipped++;
          continue;
        }
        console.error(`Error sending to ${lead.business_name}:`, err);
        throw err;
      }
    }

    return { phase: "send", eligible: (leads || []).length, sent, skipped, heldForReview, heldForQualification, skipReasons, emailed };
  }

  throw new Error(`Unknown automation phase: ${phase}`);
}
