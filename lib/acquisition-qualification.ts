type QualificationLead = {
  pain_point?: string | null;
  lead_internet_observations?: Array<{
    signal?: string;
    evidence_type?: string;
    evidenceType?: string;
    value?: string;
    source_url?: string;
    sourceUrl?: string;
    identity_score?: number | null;
    identityScore?: number | null;
    match_reasons?: string[] | null;
    matchReasons?: string[] | null;
    corroboration_count?: number | null;
    corroborationCount?: number | null;
  }>;
};
type QualificationSummary = { main_pain_point?: string; best_attack_angle?: string };
const normalize = (text?: string | null) => (text ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const OUTREACH_FACT_SIGNAL = "Outreach fact (LLM verified)";
const SERVICE_FIT = /\b(ai systems consulting|workflow implementation|business automation|business technology consulting|systems integration|workflow automation|custom software development|process improvement|technology consulting|implementation partner)\b/i;

function safeHttpsSource(value?: string) {
  try {
    const url = new URL(value || "");
    return url.protocol === "https:" && !url.username && !url.password && !url.port;
  } catch { return false; }
}

function verifiedOpportunityFacts(lead: QualificationLead) {
  return (lead.lead_internet_observations || []).filter(observation =>
    observation.signal === OUTREACH_FACT_SIGNAL
    && ((observation.evidence_type || observation.evidenceType) === "verified"
      || (observation.evidence_type || observation.evidenceType) === "single_source")
    && (observation.identity_score ?? observation.identityScore ?? 0) >= 40
    && ((observation.evidence_type || observation.evidenceType) === "verified"
      ? (observation.corroboration_count ?? observation.corroborationCount ?? 0) >= 2
      : (observation.corroboration_count ?? observation.corroborationCount ?? 0) === 1)
    && (observation.match_reasons || observation.matchReasons || []).some(reason => ["business name", "phone", "address", "owner"].includes(reason))
    && typeof observation.value === "string" && observation.value.trim().length >= 40
    && safeHttpsSource(observation.source_url || observation.sourceUrl));
}

/** Return source-backed facts suitable for owner review before outreach. */
export function getSourcedOperationalEvidence(lead: QualificationLead, summary: QualificationSummary) {
  if (!SERVICE_FIT.test(summary.best_attack_angle ?? "")) return [];
  const need = normalize(lead.pain_point);
  const hasKnownNeed = need.length >= 20 && !/not established|unable to determine|no known pain|^unknown\b/.test(need);

  const facts = verifiedOpportunityFacts(lead);
  // The sourced fact is the evidence contract. Requiring the model to repeat
  // a human-entered fact byte-for-byte creates a second, unrelated gate and
  // rejects valid evidence whenever the model paraphrases it.
  if (hasKnownNeed) return facts.filter(observation => normalize(observation.value) === need);
  // A single identity-matched source may be staged as an opportunity, but it
  // remains explicitly single-source and the owner must review it before the
  // lead can enter the sendable state. Public evidence never proves private pain.
  return facts;
}

export function hasSourcedOperationalNeed(lead: QualificationLead, summary: QualificationSummary) {
  return getSourcedOperationalEvidence(lead, summary).length > 0;
}

/**
 * Evidence strong enough for unattended first-touch outreach.
 *
 * A single source is still useful in the CRM review workspace, but it is not
 * enough to auto-authorize a cold email. Autonomous outreach requires a
 * corroborated observation, a strong business-identity match, and a concrete
 * fact from a public HTTPS source. This records what is publicly observed; it
 * does not claim to know the company's private pain or intent.
 */
export function getVerifiedOperationalEvidenceForAutomaticOutreach(
  lead: QualificationLead,
  summary: QualificationSummary,
) {
  if (!SERVICE_FIT.test(summary.best_attack_angle ?? "")) return [];
  const need = normalize(lead.pain_point);
  const hasKnownNeed = need.length >= 20 && !/not established|unable to determine|no known pain|^unknown\b/.test(need);
  return (lead.lead_internet_observations || []).filter(observation =>
    observation.signal === OUTREACH_FACT_SIGNAL
    && (observation.evidence_type || observation.evidenceType) === "verified"
    && (observation.identity_score ?? observation.identityScore ?? 0) >= 80
    && (observation.corroboration_count ?? observation.corroborationCount ?? 0) >= 2
    && (observation.match_reasons || observation.matchReasons || []).some(reason => ["business name", "phone", "address", "owner"].includes(reason))
    && typeof observation.value === "string"
    && observation.value.trim().length >= 40
    && (!hasKnownNeed || normalize(observation.value) === need)
    && safeHttpsSource(observation.source_url || observation.sourceUrl));
}

export function hasVerifiedOperationalNeedForAutomaticOutreach(
  lead: QualificationLead,
  summary: QualificationSummary,
) {
  return getVerifiedOperationalEvidenceForAutomaticOutreach(lead, summary).length > 0;
}
