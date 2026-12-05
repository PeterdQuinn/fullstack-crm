const CATEGORY_ALLOWLIST = new Set([
  'reputation', 'hiring', 'expansion', 'advertising', 'technology',
  'licensing', 'bbb', 'public_records', 'social', 'news', 'website',
]);

function publicSourceUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    url.search = '';
    url.hash = '';
    return url.href;
  } catch { return null; }
}

function compactDimension(rows, valueOf, keyName) {
  const grouped = new Map();
  for (const row of rows) {
    const key = String(valueOf(row) || '').trim().slice(0, 80);
    if (!key) continue;
    const item = grouped.get(key) || { [keyName]: key, verifiedObservations: 0, businesses: new Set(), positiveSignals: 0, negativeSignals: 0 };
    item.verifiedObservations++;
    item.businesses.add(row.lead_id);
    if (row.growth_direction > 0) item.positiveSignals++;
    if (row.growth_direction < 0) item.negativeSignals++;
    grouped.set(key, item);
  }
  return [...grouped.values()].filter(item => item.businesses.size >= 3)
    .map(item => ({ ...item, businesses: item.businesses.size }))
    .sort((a, b) => b.verifiedObservations - a.verifiedObservations).slice(0, 12);
}

/** Aggregate verified, high-identity CRM research without exposing lead identities or contact data. */
export function buildLegionIntelligence({ observations, leads, generatedAt = new Date().toISOString(), periodStart }) {
  const leadById = new Map((leads || []).filter(lead => lead.workspace_id === 'full_stack' && !lead.archived_at)
    .map(lead => [lead.id, lead]));
  const eligible = (observations || []).filter(row => leadById.has(row.lead_id)
    && row.evidence_type === 'verified' && Number(row.identity_score) >= 70
    && ['high', 'medium'].includes(row.confidence) && CATEGORY_ALLOWLIST.has(row.category)
    && publicSourceUrl(row.source_url));
  const byBusiness = new Map();
  for (const row of eligible) {
    const item = byBusiness.get(row.lead_id) || { positive: false, negative: false };
    item.positive ||= Number(row.growth_direction) > 0;
    item.negative ||= Number(row.growth_direction) < 0;
    byBusiness.set(row.lead_id, item);
  }
  const verified = eligible.map(row => ({
    id: String(row.id),
    category: row.category,
    signal: String(row.signal || row.category).slice(0, 120),
    sourceLabel: String(row.source_label || 'Public source').slice(0, 100),
    sourceUrl: publicSourceUrl(row.source_url),
    confidence: row.confidence,
    publishedAt: row.published_at || null,
    observedAt: row.observed_at || null,
    corroborationCount: Math.max(1, Number(row.corroboration_count) || 1),
    industry: leadById.get(row.lead_id)?.industry || leadById.get(row.lead_id)?.niche || null,
    state: leadById.get(row.lead_id)?.state || null,
    lead_id: row.lead_id,
    growth_direction: Number(row.growth_direction) || 0,
  }));
  const sources = [...new Map(verified.map(row => [row.id, {
    id: row.id, category: row.category, signal: row.signal, sourceLabel: row.sourceLabel,
    sourceUrl: row.sourceUrl, confidence: row.confidence, publishedAt: row.publishedAt,
    observedAt: row.observedAt, corroborationCount: row.corroborationCount,
  }])).values()].slice(0, 30);
  return {
    schemaVersion: 1,
    generatedAt,
    periodStart: periodStart || null,
    researchAvailable: eligible.length > 0,
    verifiedObservationCount: eligible.length,
    businessesWithVerifiedResearch: byBusiness.size,
    businessesWithPositiveSignals: [...byBusiness.values()].filter(item => item.positive).length,
    businessesWithNegativeSignals: [...byBusiness.values()].filter(item => item.negative).length,
    byCategory: compactDimension(verified, row => row.category, 'category'),
    byIndustry: compactDimension(verified, row => row.industry, 'industry'),
    byState: compactDimension(verified, row => row.state, 'state'),
    sources,
    privacy: { leadNamesIncluded: false, contactDetailsIncluded: false, individualLeadIdsIncluded: false },
  };
}

