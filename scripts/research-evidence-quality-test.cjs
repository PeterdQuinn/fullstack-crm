const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const sourceText = fs.readFileSync(path.resolve('lib/internet-intelligence.ts'), 'utf8');
const code = ts.transpileModule(sourceText, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const moduleExports = {};
const stubs = {
  '@/lib/fact-extraction': { extractOutreachFact: async () => null, OUTREACH_FACT_SIGNAL: 'AI-extracted source fact', LEGACY_OUTREACH_FACT_SIGNAL: 'Outreach fact (LLM verified)' },
  'node:dns/promises': { lookup: async () => [] },
  'node:https': { request: () => { throw new Error('network is not used in this test'); } },
  'node:net': { isIP: () => 0 },
  cheerio: { load: () => ({}) },
  '@/lib/pinned-public-lookup': { pinnedPublicLookup: () => () => {} },
  '@/lib/insurance/search': { searchPublicWeb: async () => ({ sources: [], provider: 'ollama', searchedAt: new Date().toISOString() }) },
  '@/lib/insurance/db': { reserveInsuranceRequest: async () => true },
  '@/lib/insurance/types': { safePublicUrl: value => value },
};
vm.runInNewContext(code, {
  exports: moduleExports, require: name => stubs[name] || require(name),
  URL, URLSearchParams, AbortSignal, Buffer, Date, Map, Set, Promise, Math, Number, String, RegExp,
  process: { env: {} }, console,
});

const { corroborateObservations } = moduleExports;
const source = (host, value) => ({ category: 'hiring', signal: 'Hiring activity', value,
  sourceUrl: `https://${host}/careers`, identityScore: 80, confidence: 'high' });
const corroborated = corroborateObservations([
  source('one.example', 'Company is hiring a service dispatcher.'),
  source('two.example', 'Company is hiring a service dispatcher.'),
]);
assert.deepEqual(corroborated.map(item => item.evidenceType), ['verified', 'verified']);
assert.deepEqual(corroborated.map(item => item.corroborationCount), [2, 2]);

const distinctClaims = corroborateObservations([
  source('one.example', 'Company is hiring a service dispatcher.'),
  source('two.example', 'Company is hiring HVAC technicians.'),
]);
assert.deepEqual(distinctClaims.map(item => item.evidenceType), ['single_source', 'single_source'],
  'two domains discussing a broad hiring category do not verify different claims');

const oneSource = corroborateObservations([source('one.example', 'Company is hiring a service dispatcher.')]);
assert.equal(oneSource[0].evidenceType, 'single_source', 'a high confidence label cannot substitute for independent evidence');
console.log('Research evidence quality: exact-claim corroboration and independent-source requirements passed.');
