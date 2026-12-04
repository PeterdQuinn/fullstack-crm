import { createClient } from "@supabase/supabase-js";
import { researchInternetPresence, type InternetObservation } from "@/lib/internet-intelligence";
import { mapWithConcurrency, researchClaimSize, researchPoolSize } from "@/lib/research-worker-pool.mjs";

// Automated internet research for leads heading into outreach.
//
// WHY THIS EXISTS: researchInternetPresence and the whole Firecrawl evidence
// pipeline shipped wired to exactly one caller — the manual /crm/research-center
// page. No scheduled job ever called it, so lead_internet_observations sat at
// zero rows and every automated email fell back to the generic opener. The
// personalised touch-1 copy had never once been sent when this was written.
//
// Research runs in the enrichment slot, an hour ahead of scoring and two ahead
// of sending, so evidence exists before anything reads it.

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export type ResearchResult = {
  processed: number;
  researched: number;
  partial: number;
  noEvidence: number;
  observations: number;
  creditsUsed: number;
  errors: string[];
};

type ResearchFactRow = {
  lead_id: string;
  field_name: string;
  label: string;
  field_value: string;
  certainty: "verified" | "single_source" | "ai_inference" | "not_found";
  source_label: string | null;
  source_url: string | null;
  source_count: number;
  researched_at: string;
};

/**
 * Keep public facts, opportunity hypotheses, and the next discovery question
 * together in the existing research-facts table. A public website cannot prove
 * a company's internal pain, so the opportunity is explicitly an inference.
 */
export function buildOperationalResearchFacts(
  lead: { id: string; business_name: string; city?: string | null; state?: string | null; website?: string | null },
  observations: InternetObservation[],
  researchedAt = new Date().toISOString(),
): ResearchFactRow[] {
  const sourced = observations.filter(item => item.value && /^https:\/\//i.test(item.sourceUrl));
  const best = [...sourced].sort((a, b) => (b.identityScore ?? 0) - (a.identityScore ?? 0))[0];
  const identity = [lead.business_name, [lead.city, lead.state].filter(Boolean).join(", ")].filter(Boolean).join(" — ");
  const facts: Array<Omit<ResearchFactRow, "lead_id">> = [
    { field_name: "scheduled_business_identity", label: "Business researched", field_value: identity, certainty: "single_source", source_label: "CRM discovery record", source_url: lead.website || null, source_count: 1, researched_at: researchedAt },
    { field_name: "scheduled_retrieval_date", label: "Research retrieved", field_value: researchedAt, certainty: "verified", source_label: "Legion research run", source_url: lead.website || null, source_count: 1, researched_at: researchedAt },
  ];
  if (best) {
    facts.push({ field_name: "scheduled_observed_evidence", label: "Observed public evidence", field_value: best.value, certainty: best.evidenceType === "verified" ? "verified" : "single_source", source_label: best.sourceLabel, source_url: best.sourceUrl, source_count: best.corroborationCount || 1, researched_at: researchedAt });
  } else {
    facts.push({ field_name: "scheduled_observed_evidence", label: "Observed public evidence", field_value: "No specific operational evidence was established from the public sources retrieved.", certainty: "not_found", source_label: null, source_url: null, source_count: 0, researched_at: researchedAt });
  }

  const signal = sourced.find(item => ["hiring", "expansion", "advertising", "technology"].includes(item.category));
  const opportunity = signal
    ? signal.category === "hiring" || signal.category === "expansion"
      ? "Unverified workflow hypothesis: added hiring or expansion may make scheduling, handoffs, or follow-up worth exploring. Public evidence does not establish that the business has a problem."
      : signal.category === "advertising"
        ? "Unverified workflow hypothesis: public advertising activity makes lead intake and source attribution a relevant discovery topic. It does not establish a tracking gap."
        : "Unverified workflow hypothesis: the public technology signal makes repeated entry and handoffs between customer systems a relevant discovery topic. It does not establish rework."
    : "No evidence-backed operational opportunity hypothesis is available yet. Ask a neutral discovery question before assigning a business need.";
  facts.push({ field_name: "scheduled_operational_hypothesis", label: "Potential operational opportunity", field_value: opportunity, certainty: signal ? "ai_inference" : "not_found", source_label: signal?.sourceLabel || null, source_url: signal?.sourceUrl || null, source_count: signal ? signal.corroborationCount || 1 : 0, researched_at: researchedAt });

  const service = signal
    ? "AI systems consulting and workflow implementation"
    : "Business automation discovery (fit not established)";
  facts.push({ field_name: "scheduled_relevant_service", label: "Relevant Full Stack service", field_value: service, certainty: "ai_inference", source_label: signal?.sourceLabel || null, source_url: signal?.sourceUrl || null, source_count: signal ? signal.corroborationCount || 1 : 0, researched_at: researchedAt });
  const nextAction = signal
    ? signal.category === "hiring" || signal.category === "expansion"
      ? "Ask whether scheduling, onboarding, or customer follow-up has become harder to coordinate as the team or service area changes. Do not state that it has."
      : signal.category === "advertising"
        ? "Ask how new inquiries are assigned, followed up, and attributed. Do not claim that their current process is deficient."
        : "Ask where customer information is re-entered or handed between systems, if anywhere. Do not claim that rework exists."
    : "Gather one public, identity-matched operational signal or ask the business an open discovery question before preparing a need-specific message.";
  facts.push({ field_name: "scheduled_recommended_next_action", label: "Recommended next action", field_value: nextAction, certainty: "ai_inference", source_label: signal?.sourceLabel || null, source_url: signal?.sourceUrl || null, source_count: signal ? signal.corroborationCount || 1 : 0, researched_at: researchedAt });
  facts.push({ field_name: "scheduled_confidence", label: "Research confidence", field_value: signal ? `${signal.confidence} confidence; opportunity is an inference, not a verified client need.` : "Low confidence; no specific operational evidence retrieved.", certainty: "ai_inference", source_label: signal?.sourceLabel || null, source_url: signal?.sourceUrl || null, source_count: signal ? signal.corroborationCount || 1 : 0, researched_at: researchedAt });
  return facts.map(fact => ({ ...fact, lead_id: lead.id }));
}

export function operationalResearchSummary(observations: InternetObservation[]) {
  const evidence = observations.find(item => ["hiring", "expansion", "advertising", "technology"].includes(item.category) && /^https:\/\//i.test(item.sourceUrl));
  return evidence
    ? `Opportunity evidence: ${evidence.value} Potential fit is an unverified discovery hypothesis; ask how the related workflow operates. ${evidence.sourceUrl}`
    : "No specific public operational signal established; ask an open discovery question before assigning a need.";
}

export function classifyResearchQuality(result: {
  provider: "firecrawl" | "company_website" | "deterministic";
  observations: InternetObservation[];
  warning?: string;
}): "complete" | "partial" | "no_evidence" {
  const identityMatched = result.observations.some(item => (item.identityScore ?? 0) >= 40 && /^https:\/\//i.test(item.sourceUrl));
  if (!identityMatched) return "no_evidence";
  return result.provider === "firecrawl" && !result.warning ? "complete" : "partial";
}

function researchQualityWarning(quality: "complete" | "partial" | "no_evidence", providerWarning?: string) {
  if (providerWarning) return "Some research sources were unavailable; persisted evidence is partial.";
  if (quality === "no_evidence") return "No identity-matched public evidence was persisted for this research run.";
  if (quality === "partial") return "Research used the business website fallback; wider source coverage was unavailable.";
  return null;
}

export function buildResearchQualityFacts(
  leadId: string,
  quality: "complete" | "partial" | "no_evidence",
  warning: string | null,
  researchedAt = new Date().toISOString(),
  evidenceCount = 0,
): ResearchFactRow[] {
  const certainty: ResearchFactRow["certainty"] = quality === "complete" ? "verified" : quality === "partial" ? "single_source" : "not_found";
  const facts: ResearchFactRow[] = [{
    lead_id: leadId, field_name: "research_evidence_quality", label: "Research evidence quality",
    field_value: quality, certainty, source_label: "Persisted Legion research run", source_url: null,
    source_count: evidenceCount, researched_at: researchedAt,
  }];
  if (warning) facts.push({
    lead_id: leadId, field_name: "research_evidence_warning", label: "Research coverage note",
    field_value: warning, certainty: quality === "no_evidence" ? "not_found" : "single_source",
    source_label: "Persisted Legion research run", source_url: null, source_count: evidenceCount,
    researched_at: researchedAt,
  });
  return facts;
}

export function dedupeResearchCandidates<T extends { business_name?: string | null; website?: string | null; city?: string | null; state?: string | null }>(leads: T[]) {
  const normalized = (value: unknown) => String(value || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[^a-z0-9]/g, "");
  const seen = new Set<string>();
  return leads.filter(lead => {
    const location = normalized([lead.city, lead.state].filter(Boolean).join(" "));
    const website = normalized(lead.website);
    const key = website ? `web:${website}:${location}` : `name:${normalized(lead.business_name)}:${location}`;
    if (key === "name::") return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function toObservation(row: any): InternetObservation {
  return {
    category: row.category, signal: row.signal, value: row.value,
    numericValue: row.numeric_value == null ? undefined : Number(row.numeric_value),
    sourceLabel: row.source_label, sourceUrl: row.source_url, confidence: row.confidence,
    growthDirection: row.growth_direction, observedAt: row.observed_at, identityScore: row.identity_score,
    matchReasons: row.match_reasons, evidenceType: row.evidence_type,
    publishedAt: row.published_at, corroborationCount: row.corroboration_count,
  };
}

// A single lead's research is four Firecrawl searches, up to five page scrapes
// and an LLM read. Each lead has a hard cap, and a small worker pool bounds
// provider concurrency while allowing independent candidates to make progress.
const PER_LEAD_TIMEOUT_MS = 70_000;

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Research exceeded ${timeoutMs / 1000}s`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function researchLeadsBatch(batchSize = 2, deadlineMs = 100_000, forceRefresh = false): Promise<ResearchResult> {
  const result: ResearchResult = { processed: 0, researched: 0, partial: 0, noEvidence: 0, observations: 0, creditsUsed: 0, errors: [] };

  // The screening RPC is the persistent queue and is the only entry point to
  // this bounded, provider-backed stage. It applies row locks so simultaneous
  // scheduled/manual runs cannot spend research credits on the same business.
  // Claim only the bounded number of records this invocation will start.
  // Previously this was floor(45s / 70s), clamped to one, and then processed
  // sequentially: every scheduled call could ever research only one lead.
  // Claiming more than the pool can start would leave rows `running` until TTL.
  const concurrency = researchPoolSize(process.env.RESEARCH_CONCURRENCY);
  const claimLimit = researchClaimSize(batchSize, concurrency);
  const perLeadTimeoutMs = Math.min(PER_LEAD_TIMEOUT_MS, Math.max(1, deadlineMs - 20_000));
  const { data: claims, error: claimError } = await supabase.rpc("claim_prospect_research_batch", {
    p_limit: claimLimit,
    p_force_refresh: forceRefresh,
  });
  if (claimError) {
    result.errors.push(`Cannot claim screened research candidates: ${claimError.message}`);
    return result;
  }
  const claimedIds = (claims || []).map((claim: any) => typeof claim === "string" ? claim : claim.lead_id).filter(Boolean);
  if (!claimedIds.length) return result;

  const { data: candidateRows, error: candidateError } = await supabase
    .from("leads")
    .select("id, business_name, website, city, state, industry, niche, updated_at, phone, address, owner_name, technologies, google_rating, google_review_count, lead_internet_intelligence(researched_at,summary)")
    .in("id", claimedIds)
    .eq("opt_out", false).eq("bounced", false).eq("complained", false)
    .neq("status", "Do Not Contact")
    .is("archived_at", null);
  if (candidateError) {
    await Promise.all(claimedIds.map((leadId: string) => supabase.rpc("finish_prospect_research", { p_lead_id: leadId, p_outcome: "failed" })));
    result.errors.push(`Cannot load claimed research candidates: ${candidateError.message}`);
    return result;
  }
  const candidateById = new Map((candidateRows || []).map((lead: any) => [lead.id, lead]));
  const claimedLeads = claimedIds.map((id: string) => candidateById.get(id)).filter(Boolean) as any[];
  const due = dedupeResearchCandidates(claimedLeads);
  const researchedLeadIds = new Set(due.map((lead: any) => lead.id));
  const duplicateBusinessIds = claimedLeads.filter((lead: any) => !researchedLeadIds.has(lead.id)).map((lead: any) => lead.id);
  await Promise.all(duplicateBusinessIds.map((leadId: string) => supabase.rpc("finish_prospect_research", {
    p_lead_id: leadId, p_outcome: "duplicate_business",
  })));
  const missingClaims = claimedIds.filter((id: string) => !candidateById.has(id));
  await Promise.all(missingClaims.map((leadId: string) => supabase.rpc("finish_prospect_research", { p_lead_id: leadId, p_outcome: "failed" })));
  if (missingClaims.length) result.errors.push(`${missingClaims.length} claimed leads changed eligibility before research`);

  await mapWithConcurrency(due, concurrency, async (lead: any) => {
    result.processed++;
    try {
      const { data: previousRows, error: previousError } = await supabase
        .from("lead_internet_observations").select("*").eq("lead_id", lead.id)
        .order("observed_at", { ascending: false }).limit(200);
      if (previousError) throw new Error(`Cannot read previous evidence: ${previousError.message}`);

      const internet = await withTimeout(
        researchInternetPresence(lead as any, (previousRows || []).map(toObservation)),
        perLeadTimeoutMs,
      );

      const researchedAt = new Date().toISOString();
      const researchQuality = classifyResearchQuality(internet);

      if (internet.observations.length) {
        const { error: saveError } = await supabase.from("lead_internet_observations").insert(
          internet.observations.map((item) => ({
            lead_id: lead.id, category: item.category, signal: item.signal, value: item.value,
            numeric_value: item.numericValue ?? null, source_label: item.sourceLabel, source_url: item.sourceUrl,
            confidence: item.confidence, growth_direction: item.growthDirection, observed_at: item.observedAt,
            identity_score: item.identityScore ?? null, match_reasons: item.matchReasons || [],
            evidence_type: item.evidenceType || "single_source", published_at: item.publishedAt || null,
            corroboration_count: item.corroborationCount || 1,
          }))
        );
        if (saveError) throw new Error(`Evidence was gathered but not saved: ${saveError.message}`);
        result.observations += internet.observations.length;
      }

      const qualityWarning = researchQualityWarning(researchQuality, internet.warning);
      const facts = [
        ...buildOperationalResearchFacts(lead, internet.observations, researchedAt),
        ...buildResearchQualityFacts(lead.id, researchQuality, qualityWarning, researchedAt,
          internet.observations.filter(item => (item.identityScore ?? 0) >= 40).length),
      ];
      const { error: factsError } = await supabase.from("lead_research_facts").upsert(facts, { onConflict: "lead_id,field_name" });
      if (factsError) throw new Error(`Research findings were gathered but not saved: ${factsError.message}`);

      const { error: intelligenceError } = await supabase.from("lead_internet_intelligence").upsert({
        lead_id: lead.id, footprint_score: internet.footprintScore, momentum_score: internet.momentumScore,
        momentum_label: internet.momentumLabel, summary: operationalResearchSummary(internet.observations), provider: internet.provider,
        credits_used: internet.creditsUsed, researched_at: researchedAt,
      });
      if (intelligenceError) throw new Error(`Research summary was not saved: ${intelligenceError.message}`);

      const { data: finished, error: finishError } = await supabase.rpc("finish_prospect_research", {
        p_lead_id: lead.id, p_outcome: "completed",
      });
      if (finishError || finished !== true) throw new Error(`Could not persist research completion${finishError ? `: ${finishError.message}` : ""}`);

      result.creditsUsed += internet.creditsUsed;
      result.researched++;
      if (researchQuality === "partial") result.partial++;
      if (researchQuality === "no_evidence") result.noEvidence++;
    } catch (err) {
      const { error: finishError } = await supabase.rpc("finish_prospect_research", {
        p_lead_id: lead.id, p_outcome: "failed",
      });
      if (finishError) result.errors.push(`Could not persist failed research checkpoint for ${lead.business_name}`);
      result.errors.push(`${lead.business_name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  return result;
}
