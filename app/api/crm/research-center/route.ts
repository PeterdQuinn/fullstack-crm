import { FALLBACK_SCORE, SCORE_SEND_THRESHOLD, scoreAllowsSend } from "@/lib/score-thresholds";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { generateLeadSummary } from "@/lib/grok";
import { logStatusChange } from "@/lib/audit";
import { looksLikeRealEmail } from "@/lib/email-validation";
import { buildResearchFacts } from "@/lib/research-evidence";
import { classifyResearchQuality } from "@/lib/research-quality.mjs";
import { researchInternetPresence, type InternetObservation } from "@/lib/internet-intelligence";
import { buildResearchQualityFacts } from "@/lib/lead-research";
import { EMAIL_FAILURE_STATUS } from "@/lib/suppression";
import { TERMINAL_STATUSES } from "@/lib/queue-definitions";
import { hasVerifiedContactBasis } from "@/lib/contact-basis";
import { hasSourcedOperationalNeed } from "@/lib/acquisition-qualification";
import { marketApproved, marketRejectionReason } from "@/lib/outreach-markets";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, cache: "no-store" }) } }
);

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;
export const maxDuration = 60;

// The page exists to fill in missing contact data, but it only listed leads in
// four early statuses — two of which ("Needs Data", "Ready for AI Summary") no
// lead has ever held. Meanwhile 153 leads sat at "Ready for Outreach" with no
// email address, and 24 at "Bad Email" needing a replacement address: exactly
// the work this page is for, excluded from it. Membership is now "is this lead
// missing what we need to contact it", not "is it early in the pipeline".
const RESEARCH_STATUSES = ["New", "Needs Data", "Ready for AI Summary", "Scored"];
const JUNK_EMAIL = /duckduckgo|example\.(com|org|net)|error|noreply|no-reply|@sentry\./i;

export async function GET() {
  try {
    const { data, error } = await supabase
      .from("leads")
      .select(`
        id, business_name, owner_name, contact_name, phone, email, website, contact_basis, contact_basis_logged_at,
        address, city, state, postal_code, niche, industry, status,
        short_description, technologies, current_software, source,
        employees, employee_count, annual_revenue, founded_year,
        monthly_spend_estimate, google_rating, google_review_count,
        created_at, updated_at,
        lead_ai_summaries(lead_score, confidence_level, main_pain_point,
          pain_reason, best_attack_angle, recommended_first_message,
          recommended_follow_up, missing_data_needed, updated_at),
        lead_socials(platform, url, username, is_active)
      `)
      .or([
        `status.in.(${RESEARCH_STATUSES.join(",")})`,
        "email.is.null",
        "email.eq.",
        `status.eq.${EMAIL_FAILURE_STATUS}`,
      ].join(","))
      .not("status", "in", `(${TERMINAL_STATUSES.join(",")})`)
      .is("archived_at", null)
      .eq("opt_out", false)
      .eq("complained", false)
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) throw error;

    const leadIds = (data || []).map((lead: any) => lead.id);
    const { data: storedFacts, error: factsError } = leadIds.length
      ? await supabase.from("lead_research_facts").select("lead_id, field_name, label, field_value, certainty, source_label, source_url, source_count, researched_at").in("lead_id", leadIds)
      : { data: [], error: null };
    const factsByLead = new Map<string, any[]>();
    for (const row of storedFacts || []) {
      const list = factsByLead.get(row.lead_id) || [];
      list.push({ ...row, value: row.field_value });
      factsByLead.set(row.lead_id, list);
    }
    const { data: intelligenceRows, error: intelligenceError } = leadIds.length
      ? await supabase.from("lead_internet_intelligence").select("*").in("lead_id", leadIds)
      : { data: [], error: null };
    const { data: observationRows } = leadIds.length && !intelligenceError
      ? await supabase.from("lead_internet_observations").select("*").in("lead_id", leadIds).order("observed_at", { ascending: false }).limit(1000)
      : { data: [] };
    const intelligenceByLead = new Map((intelligenceRows || []).map((row: any) => [row.lead_id, row]));
    const observationsByLead = new Map<string, any[]>();
    for (const row of observationRows || []) {
      const list = observationsByLead.get(row.lead_id) || [];
      if (list.length < 30) list.push(row);
      observationsByLead.set(row.lead_id, list);
    }

    return NextResponse.json((data || []).map((lead: any) => {
      const researchFacts = factsByLead.get(lead.id) || buildResearchFacts(lead);
      if (lead.contact_basis) researchFacts.unshift({ field_name: "contact_basis", label: "Contact basis", value: lead.contact_basis, certainty: "single_source", source_label: lead.contact_basis_logged_at ? "Verified contact source recorded in CRM" : "Existing CRM contact basis", source_url: String(lead.contact_basis).startsWith("Business email published on ") ? lead.website : null, source_count: 1, researched_at: lead.contact_basis_logged_at || lead.updated_at });
      const intelligence = intelligenceByLead.get(lead.id) as any;
      const persistedQuality = researchFacts.find((fact: any) => fact.field_name === "research_evidence_quality")?.field_value || "no_evidence";
      const persistedWarning = researchFacts.find((fact: any) => fact.field_name === "research_evidence_warning")?.field_value || null;
      const internetFacts = (observationsByLead.get(lead.id) || []).filter((item: any) => item.identity_score >= 40).slice(0, 10).map((item: any, index: number) => ({ field_name: `internet_${item.category}_${index}`, label: item.signal, value: item.value, certainty: item.evidence_type === "verified" ? "verified" : "single_source", source_label: `${item.source_label}${item.corroboration_count > 1 ? ` (${item.corroboration_count} sources)` : ""}`, source_url: item.source_url, source_count: item.corroboration_count || 1, researched_at: item.published_at || item.observed_at }));
      researchFacts.unshift(...internetFacts);
      if (intelligence) researchFacts.unshift(
        { field_name: "internet_footprint", label: "Internet footprint", value: `${intelligence.footprint_score}/100`, certainty: "ai_inference", source_label: "Dated internet observations", source_url: null, source_count: (observationsByLead.get(lead.id) || []).length, researched_at: intelligence.researched_at },
        { field_name: "growth_momentum", label: "Growth momentum", value: `${intelligence.momentum_score > 0 ? "+" : ""}${intelligence.momentum_score} — ${intelligence.momentum_label}. ${intelligence.summary}`, certainty: "ai_inference", source_label: "Deterministic signal score", source_url: null, source_count: (observationsByLead.get(lead.id) || []).filter((item: any) => item.growth_direction !== 0).length, researched_at: intelligence.researched_at },
      );
      const sourceCandidates = [
        lead.website ? { label: "Company website", url: lead.website } : null,
        ...(lead.lead_socials || []).filter((item: any) => item.is_active && item.url).map((item: any) => ({ label: item.platform, url: item.url })),
        ...researchFacts.filter((fact: any) => fact.source_url).map((fact: any) => ({ label: fact.source_label || fact.label, url: fact.source_url })),
        ...(observationsByLead.get(lead.id) || []).map((item: any) => ({ label: `${item.category}: ${item.signal}`, url: item.source_url })),
      ].filter(Boolean) as Array<{ label: string; url: string }>;
      const sources = [...new Map(sourceCandidates.map((source) => [source.url, source])).values()];
      return {
        ...lead,
        ai_summary: Array.isArray(lead.lead_ai_summaries) ? lead.lead_ai_summaries[0] || null : lead.lead_ai_summaries,
        research_facts: researchFacts,
        evidence_storage_ready: !factsError,
        internet_intelligence: intelligence || null,
        research_quality: persistedQuality,
        research_warning: persistedWarning,
        internet_observations: observationsByLead.get(lead.id) || [],
        internet_storage_ready: !intelligenceError,
        sources,
      };
    }));
  } catch (error) {
    console.error("Research Center load error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load research leads" }, { status: 500 });
  }
}

async function selectedResearch(lead: any) {
  let scraped: any = {};
  if (lead.website) {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "");
    const cronSecret = process.env.CRON_SECRET;
    if (!appUrl || !cronSecret) {
      throw new Error("Research scraper is not configured for authenticated production access");
    }
    const base = appUrl.replace(/\/$/, "");
    const response = await fetch(`${base}/api/scrape-phone`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cronSecret}`,
      },
      cache: "no-store",
      body: JSON.stringify({ website: lead.website, business_name: lead.business_name, city: lead.city || "", fast: true }),
    });
    if (!response.ok) {
      // Keep provider and credential details out of logs and API responses.
      console.error("Research scraper request failed", { status: response.status });
      throw new Error(`Research scraper request failed with HTTP ${response.status}`);
    }
    scraped = await response.json();
  }

  const updates: Record<string, unknown> = {};
  if (scraped.email && !JUNK_EMAIL.test(scraped.email) && looksLikeRealEmail(scraped.email)) {
    if (!lead.email) updates.email = scraped.email;
    if ((!lead.email || lead.email.trim().toLowerCase() === scraped.email.trim().toLowerCase()) && !lead.contact_basis) {
      updates.contact_basis = `Business email published on ${lead.website}`;
      updates.contact_basis_logged_at = new Date().toISOString();
    }
  }
  if (scraped.phone && !lead.phone) updates.phone = scraped.phone;
  if (scraped.owner && !lead.owner_name) updates.owner_name = scraped.owner;
  if (scraped.current_software && !lead.current_software) updates.current_software = scraped.current_software;
  if (scraped.description && !lead.short_description) updates.short_description = scraped.description;
  if (scraped.address && !lead.address) updates.address = scraped.address;
  if (scraped.technologies && !lead.technologies) updates.technologies = scraped.technologies;

  // Signals ride along so the summary prompt can cite the contractor's own site.
  const enriched = { ...lead, ...updates, hvac_signals: scraped.hvac_signals };
  const researchFacts = buildResearchFacts(enriched, scraped);
  const { data: previousRows } = await supabase.from("lead_internet_observations").select("*").eq("lead_id", lead.id).order("observed_at", { ascending: false }).limit(200);
  const previous: InternetObservation[] = (previousRows || []).map((row: any) => ({ category: row.category, signal: row.signal, value: row.value, numericValue: row.numeric_value == null ? undefined : Number(row.numeric_value), sourceLabel: row.source_label, sourceUrl: row.source_url, confidence: row.confidence, growthDirection: row.growth_direction, observedAt: row.observed_at, identityScore: row.identity_score, matchReasons: row.match_reasons, evidenceType: row.evidence_type, publishedAt: row.published_at, corroborationCount: row.corroboration_count }));
  const internet = await researchInternetPresence(enriched, previous);
  const researchQuality = classifyResearchQuality(internet);
  const summary = await generateLeadSummary({
    ...enriched,
    public_observations: internet.observations.filter(item => (item.identityScore ?? 0) >= 40).map(item => ({
      signal: item.signal, value: item.value, sourceUrl: item.sourceUrl,
      evidenceType: item.evidenceType || "single_source", corroborationCount: item.corroborationCount || 1,
    })),
  });
  const { error: summaryError } = await supabase.from("lead_ai_summaries").upsert({
    lead_id: lead.id,
    main_pain_point: summary.main_pain_point,
    pain_reason: summary.pain_reason,
    best_attack_angle: summary.best_attack_angle,
    recommended_first_message: summary.recommended_first_message,
    recommended_follow_up: summary.recommended_follow_up,
    lead_score: summary.lead_score,
    confidence_level: summary.confidence_level,
    missing_data_needed: summary.missing_data_needed,
  }, { onConflict: "lead_id" });
  if (summaryError) throw new Error(summaryError.message);

  const { error: leadError } = await supabase.from("leads").update({ ...updates, status: "Scored", updated_at: new Date().toISOString() }).eq("id", lead.id);
  if (leadError) throw new Error(leadError.message);

  const { error: observationError } = internet.observations.length ? await supabase.from("lead_internet_observations").insert(internet.observations.map((item) => ({ lead_id: lead.id, category: item.category, signal: item.signal, value: item.value, numeric_value: item.numericValue ?? null, source_label: item.sourceLabel, source_url: item.sourceUrl, confidence: item.confidence, growth_direction: item.growthDirection, observed_at: item.observedAt, identity_score: item.identityScore ?? null, match_reasons: item.matchReasons || [], evidence_type: item.evidenceType || "single_source", published_at: item.publishedAt || null, corroboration_count: item.corroborationCount || 1 }))) : { error: null };
  const persistedQuality = observationError ? "no_evidence" : researchQuality;
  const researchWarning = observationError
    ? "Research evidence was found but observation persistence failed."
    : internet.warning
    ? "Some research sources were unavailable; persisted evidence is partial."
    : persistedQuality === "no_evidence"
      ? "No identity-matched public evidence was persisted for this research run."
      : persistedQuality === "partial"
        ? "Research used the business website fallback; wider source coverage was unavailable."
        : null;
  const { error: intelligenceError } = await supabase.from("lead_internet_intelligence").upsert({ lead_id: lead.id, footprint_score: internet.footprintScore, momentum_score: internet.momentumScore, momentum_label: internet.momentumLabel, summary: internet.summary, provider: internet.provider, credits_used: internet.creditsUsed, researched_at: new Date().toISOString() });
  researchFacts.push(...buildResearchQualityFacts(lead.id, persistedQuality, researchWarning,
    new Date().toISOString(), internet.observations.filter(item => (item.identityScore ?? 0) >= 40).length)
    .map(({ field_value, ...fact }) => ({ ...fact, value: field_value })));
  const { error: factsError } = await supabase.from("lead_research_facts").upsert(
    researchFacts.map((fact) => ({ lead_id: lead.id, field_name: fact.field_name, label: fact.label, field_value: fact.value,
      certainty: fact.certainty, source_label: fact.source_label, source_url: fact.source_url,
      source_count: fact.source_count, researched_at: fact.researched_at })),
    { onConflict: "lead_id,field_name" }
  );
  const evidenceWarning = factsError
    ? "Research findings were calculated but could not be persisted in the existing research-facts table."
    : null;
  const internetWarning = observationError || intelligenceError ? "Internet intelligence was calculated but not fully stored." : internet.warning || null;

  const socialCandidates = [
    ["facebook", scraped.facebook_url], ["instagram", scraped.instagram_url],
    ["linkedin", scraped.linkedin_url], ["twitter", scraped.twitter_url],
    ["google_business", scraped.google_business_url || scraped.google_profile],
  ].filter((entry) => entry[1]);
  for (const [platform, url] of socialCandidates) {
    const { data: existing } = await supabase.from("lead_socials").select("id").eq("lead_id", lead.id).eq("platform", platform).maybeSingle();
    if (!existing) await supabase.from("lead_socials").insert({ lead_id: lead.id, platform, url, is_active: true });
  }
  await logStatusChange({ leadId: lead.id, from: lead.status, to: "Scored", source: "owner", reason: "Manual AI research completed" });
  return { summary, researchQuality: factsError ? "no_evidence" : persistedQuality, evidenceWarning: [evidenceWarning, internetWarning].filter(Boolean).join(" ") || null };
}

export async function POST(req: NextRequest) {
  try {
    const { leadId, action, researchReviewed } = await req.json();
    if (!leadId || !action) return NextResponse.json({ error: "Lead and action are required" }, { status: 400 });

    const { data: lead, error } = await supabase.from("leads").select("*").eq("id", leadId).single();
    if (error || !lead) return NextResponse.json({ error: "Lead was not found" }, { status: 404 });

    if ((lead.opt_out || lead.status === "Do Not Contact" || lead.bounced || lead.complained) && action !== "do_not_contact") {
      return NextResponse.json({ error: "This lead is suppressed and cannot enter an outreach workflow" }, { status: 409 });
    }

    if (action === "research") {
      const { summary, researchQuality, evidenceWarning } = await selectedResearch(lead);
      return NextResponse.json({ success: true, summary, researchQuality, warning: evidenceWarning });
    }

    let updates: Record<string, unknown>;
    let reason: string;
    if (action === "approve_email") {
      const { data: score } = await supabase.from("lead_ai_summaries")
        .select("lead_score, confidence_level, main_pain_point, best_attack_angle").eq("lead_id", leadId).maybeSingle();
      const { data: observations, error: observationsError } = await supabase.from("lead_internet_observations")
        .select("signal, evidence_type, value, source_url, identity_score, match_reasons, corroboration_count")
        .eq("lead_id", leadId);
      if (observationsError) throw observationsError;
      if (!lead.email) return NextResponse.json({ error: "An email address is required before approval" }, { status: 409 });
      if (!hasVerifiedContactBasis(lead.contact_basis)) return NextResponse.json({ error: "A verified contact source is required before email approval" }, { status: 409 });
      if (!marketApproved(lead)) return NextResponse.json({ error: marketRejectionReason(lead) }, { status: 409 });
      if (!score || !scoreAllowsSend(score.lead_score)) return NextResponse.json({ error: `A reviewed score of at least ${SCORE_SEND_THRESHOLD} is required (an exact ${FALLBACK_SCORE} means the scorers were down)` }, { status: 409 });
      if (!hasSourcedOperationalNeed({ ...lead, lead_internet_observations: observations || [] }, score)) {
        return NextResponse.json({ error: "A relevant, identity-matched public fact with a valid source is required before email approval. Single-source findings remain unverified until you review the source. Public evidence is not proof of internal business pain." }, { status: 409 });
      }
      if (researchReviewed !== true) return NextResponse.json({ error: "Review the listed sources and confirm what is factual versus unverified before approving outreach" }, { status: 409 });
      updates = { status: "Ready for Outreach" }; reason = "Approved for Email Workspace";
    } else if (action === "move_calls") {
      if (!lead.phone) return NextResponse.json({ error: "A phone number is required before moving to Calls" }, { status: 409 });
      updates = { status: "Call Needed" }; reason = "Approved for Call Workspace";
    } else if (action === "needs_more") {
      updates = { status: "Needs Data" }; reason = "More research requested";
    } else if (action === "reject") {
      updates = { status: "Dead" }; reason = "Lead rejected during research";
    } else if (action === "do_not_contact") {
      updates = { status: "Do Not Contact", opt_out: true, status_before_suppression: lead.status }; reason = "Suppressed during research";
    } else {
      return NextResponse.json({ error: "Unknown research action" }, { status: 400 });
    }

    const nextStatus = String(updates.status);
    const { error: updateError } = await supabase.from("leads").update({ ...updates, updated_at: new Date().toISOString() }).eq("id", leadId);
    if (updateError) throw new Error(updateError.message);
    await logStatusChange({ leadId, from: lead.status, to: nextStatus, source: "owner", reason });
    if (action === "do_not_contact") {
      await supabase.from("follow_up_tasks").update({ status: "cancelled", completed_at: new Date().toISOString(), notes: "Cancelled because contact was suppressed" }).eq("lead_id", leadId).eq("status", "pending");
    }
    return NextResponse.json({ success: true, status: nextStatus });
  } catch (error) {
    console.error("Research Center action error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Research action failed" }, { status: 500 });
  }
}
