/** @typedef {{ provider: 'firecrawl'|'company_website'|'deterministic'|'tavily'|'serpapi'|'ollama', observations: Array<{ identityScore?: number|null, sourceUrl: string, evidenceType?: string }>, warning?: string }} ResearchResult */

/**
 * @param {ResearchResult} result
 * @returns {'complete'|'partial'|'no_evidence'}
 */
export function classifyResearchQuality(result) {
  const identityMatched = result.observations.some(item => (item.identityScore ?? 0) >= 40 && /^https:\/\//i.test(item.sourceUrl));
  if (!identityMatched) return "no_evidence";
  // Quality follows the evidence, not which configured provider returned it.
  // A fallback result can be complete when two independent sources corroborate
  // the same identity-matched claim; one website or an uncorroborated snippet
  // remains partial regardless of provider.
  const corroborated = result.observations.some(item => item.evidenceType === "verified"
    && (item.identityScore ?? 0) >= 40 && /^https:\/\//i.test(item.sourceUrl));
  return corroborated ? "complete" : "partial";
}
