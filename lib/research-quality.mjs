/** @typedef {{ provider: 'firecrawl'|'company_website'|'deterministic', observations: Array<{ identityScore?: number|null, sourceUrl: string }>, warning?: string }} ResearchResult */

/**
 * @param {ResearchResult} result
 * @returns {'complete'|'partial'|'no_evidence'}
 */
export function classifyResearchQuality(result) {
  const identityMatched = result.observations.some(item => (item.identityScore ?? 0) >= 40 && /^https:\/\//i.test(item.sourceUrl));
  if (!identityMatched) return "no_evidence";
  return result.provider === "firecrawl" && !result.warning ? "complete" : "partial";
}
