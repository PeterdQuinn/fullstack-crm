import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildLegionIntelligence } from '../lib/legion-intelligence.mjs';

const leads = [
  { id: 'lead-a', workspace_id: 'full_stack', industry: 'HVAC', state: 'Arizona', archived_at: null, business_name: 'Private HVAC A', email: 'private-a@example.test' },
  { id: 'lead-b', workspace_id: 'full_stack', industry: 'HVAC', state: 'Arizona', archived_at: null, business_name: 'Private HVAC B', email: 'private-b@example.test' },
  { id: 'lead-c', workspace_id: 'full_stack', industry: 'HVAC', state: 'Arizona', archived_at: null, business_name: 'Private HVAC C', email: 'private-c@example.test' },
  { id: 'lead-d', workspace_id: 'producerforge', industry: 'Insurance', state: 'Arizona', archived_at: null, business_name: 'Other workspace', email: 'other@example.test' },
];
const observations = [
  ...['lead-a', 'lead-b', 'lead-c'].map((lead_id, index) => ({
    id: `observation-${index}`, lead_id, category: 'hiring', signal: 'Hiring activity', source_label: 'Official website',
    source_url: 'https://example.test/careers?private=discard-this', confidence: 'high', growth_direction: 1,
    identity_score: 90, evidence_type: 'verified', published_at: '2026-11-30T00:00:00Z',
    observed_at: '2026-12-01T00:00:00Z', corroboration_count: 2,
  })),
  { id: 'single-source', lead_id: 'lead-a', category: 'expansion', signal: 'Expansion', source_label: 'Unverified',
    source_url: 'https://example.test/news', confidence: 'low', growth_direction: 1, identity_score: 95, evidence_type: 'single_source' },
  { id: 'low-identity', lead_id: 'lead-b', category: 'advertising', signal: 'Ad activity', source_label: 'Search',
    source_url: 'https://example.test/ads', confidence: 'high', growth_direction: 1, identity_score: 35, evidence_type: 'verified' },
  { id: 'insecure-url', lead_id: 'lead-c', category: 'news', signal: 'News', source_label: 'Search',
    source_url: 'http://example.test/news', confidence: 'high', growth_direction: 1, identity_score: 90, evidence_type: 'verified' },
  { id: 'other-tenant', lead_id: 'lead-d', category: 'hiring', signal: 'Hiring activity', source_label: 'Official website',
    source_url: 'https://other.example/jobs', confidence: 'high', growth_direction: 1, identity_score: 95, evidence_type: 'verified' },
];

const result = buildLegionIntelligence({ observations, leads, generatedAt: '2026-12-04T17:00:00Z', periodStart: '2026-09-05T17:00:00Z' });
const middleware = await readFile(new URL('../middleware.ts', import.meta.url), 'utf8');
assert.match(middleware, /"\/api\/crm\/:path\*"/, 'the CRM intelligence route remains behind the authenticated CRM API prefix');
assert.equal(result.verifiedObservationCount, 3);
assert.equal(result.businessesWithVerifiedResearch, 3);
assert.equal(result.businessesWithPositiveSignals, 3);
assert.equal(result.byIndustry[0].industry, 'HVAC');
assert.equal(result.byIndustry[0].businesses, 3);
assert.equal(result.sources.length, 3);
assert.equal(result.sources[0].sourceUrl, 'https://example.test/careers');
assert.equal(result.privacy.leadNamesIncluded, false);
assert.equal(result.privacy.contactDetailsIncluded, false);
assert.equal(result.privacy.individualLeadIdsIncluded, false);
assert.equal(JSON.stringify(result).includes('private-a@example.test'), false);
assert.equal(JSON.stringify(result).includes('Private HVAC A'), false);
console.log('Legion intelligence export: verified observations, workspace scope, aggregation threshold, and PII exclusion passed.');
