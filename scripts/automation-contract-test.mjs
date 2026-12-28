#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, ".automation-contract-build");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

for (const line of (!process.env.CI && fs.existsSync(path.join(root, ".env.local")) ? read(".env.local") : "").split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
  const i = trimmed.indexOf("=");
  process.env[trimmed.slice(0, i).trim()] ||= trimmed.slice(i + 1).trim();
}

fs.rmSync(out, { recursive: true, force: true });

// Compile through a real tsconfig rather than bare CLI flags. Two reasons, both
// of which have already broken this test:
//   - `@/lib/...` imports need the project's path alias. research-evidence.ts
//     started importing @/lib/hvac-signals and the flag-only build could not
//     resolve it, so `npm test` failed on a file that compiles fine in the app.
//   - without `strict`, discriminated unions in lib/ do not narrow, so this
//     harness reported type errors the real build does not have.
// Matching tsconfig.json here means the test checks the code as it actually
// ships instead of a weaker dialect of it.
const tsconfigPath = path.join(root, ".automation-contract-tsconfig.json");
fs.writeFileSync(
  tsconfigPath,
  JSON.stringify(
    {
      compilerOptions: {
        outDir: out,
        module: "esnext",
        target: "es2022",
        moduleResolution: "bundler",
        skipLibCheck: true,
        strict: true,
        baseUrl: ".",
        paths: { "@/*": ["./*"] },
      },
      files: [
        "lib/email-validation.ts",
        "lib/email-templates.ts",
        "lib/unsubscribe-token.ts",
        "lib/email-sequence.ts",
        "lib/lead-stats.ts",
        "lib/research-evidence.ts",
        "lib/internet-intelligence.ts",
        // Imported by research-evidence.ts; must be emitted or the rewrite
        // below would point at a file that does not exist.
        "lib/hvac-signals.ts",
        "lib/contact-basis.ts",
        "lib/server-app-origin.ts",
        "lib/pinned-public-lookup.ts",
      ],
    },
    null,
    2
  )
);
try {
  execFileSync("npx", ["tsc", "--project", tsconfigPath], { cwd: root, stdio: "inherit" });
} finally {
  fs.rmSync(tsconfigPath, { force: true });
}

// tsc type-checks path aliases but does not rewrite them in the emitted JS, so
// `import ... from "@/lib/hvac-signals"` survives into the output and Node's ESM
// loader treats it as a bare package name. Rewrite aliases to relative
// specifiers (and add the .js extension Node requires) so the modules below can
// actually be imported.
function emittedJavaScript(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? emittedJavaScript(target) : entry.name.endsWith(".js") ? [target] : [];
  });
}
for (const target of emittedJavaScript(out)) {
  const src = fs.readFileSync(target, "utf8");
  const rewritten = src.replaceAll('"./ai-budget"', '"./ai-budget.js"').replace(
    /(\bfrom\s*["'])@\/lib\/([^"']+)(["'])/g,
    (_m, head, mod, tail) => `${head}./${mod}.js${tail}`
  ).replace(
    /(\bfrom\s*["'])(\.{1,2}\/[^"']+)(["'])/g,
    (_m, head, specifier, tail) => /\.js$/.test(specifier) ? `${head}${specifier}${tail}` : `${head}${specifier}.js${tail}`
  );
  if (rewritten !== src) fs.writeFileSync(target, rewritten);
}

const emailValidation = await import(`file://${path.join(out, "email-validation.js")}`);
const emailTemplates = await import(`file://${path.join(out, "email-templates.js")}`);
const emailSequence = await import(`file://${path.join(out, "email-sequence.js")}`);
const leadStats = await import(`file://${path.join(out, "lead-stats.js")}`);
const researchEvidence = await import(`file://${path.join(out, "research-evidence.js")}`);
const internetIntelligence = await import(`file://${path.join(out, "internet-intelligence.js")}`);
const contactBasis = await import(`file://${path.join(out, "contact-basis.js")}`);
const serverAppOrigin = await import(`file://${path.join(out, "server-app-origin.js")}`);

const originalFetch = globalThis.fetch;
const firecrawlEnvNames = ["FIRECRAWL_API_KEY", "FIRE_CRAWL_API_KEY", "FIRECRAWL_API_KEYS", "FIRECRAWL_KEY"];
const providerEnvNames = [...firecrawlEnvNames, "PRODUCERFORGE_OLLAMA_API_KEY", "SERPAPI_API_KEY"];
const originalProviderEnv = Object.fromEntries(providerEnvNames.map(name => [name, process.env[name]]));
for (const name of firecrawlEnvNames) delete process.env[name];
delete process.env.PRODUCERFORGE_OLLAMA_API_KEY;
delete process.env.SERPAPI_API_KEY;
process.env.FIRE_CRAWL_API_KEY = "synthetic-invalid-provider-key";
let providerCalls = 0;
globalThis.fetch = async () => { providerCalls++; return { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) }; };
let invalidResearchFallback = null;
let invalidResearchRepeatDidNotCallProvider = false;
try {
  invalidResearchFallback = await internetIntelligence.researchInternetPresence({ business_name: "Synthetic HVAC", city: "Phoenix", state: "AZ" });
  const firstCallCount = providerCalls;
  const repeated = await internetIntelligence.researchInternetPresence({ business_name: "Synthetic HVAC", city: "Phoenix", state: "AZ" });
  invalidResearchRepeatDidNotCallProvider = providerCalls === firstCallCount && repeated.provider === "deterministic";
} finally {
  globalThis.fetch = originalFetch;
  for (const name of providerEnvNames) {
    if (originalProviderEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalProviderEnv[name];
  }
}

let passed = 0;
let failed = 0;
function check(name, condition) {
  if (condition) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.error(`  FAIL  ${name}`); }
}

const pinnedLookup = await import(`file://${path.join(out, "pinned-public-lookup.js")}`);
pinnedLookup.pinnedPublicLookup("93.184.216.34")("example.com", { all: true }, (error, addresses) => {
  check("pinned public lookup returns the current Node all-address result shape", error === null && JSON.stringify(addresses) === JSON.stringify([{ address: "93.184.216.34", family: 4 }]));
});
pinnedLookup.pinnedPublicLookup("93.184.216.34")("example.com", { all: false }, (error, address, family) => {
  check("pinned public lookup preserves the single-address overload", error === null && address === "93.184.216.34" && family === 4);
});

check("valid prospect email accepted", emailValidation.looksLikeRealEmail("owner@hvaccompany.com"));
for (const bad of ["logo@2x.png", "no-reply@example.com", "a@sentry.io", "x@gmail.com%20"]) {
  check(`bad email rejected: ${bad}`, !emailValidation.looksLikeRealEmail(bad));
}

check("mailing address gate matches actual configuration", (emailTemplates.sendBlockedReason() === null) === emailTemplates.mailingAddressConfigured());
check("missing mailing address blocks sends", emailTemplates.mailingAddressConfigured() || Boolean(emailTemplates.sendBlockedReason()));
const rendered = emailTemplates.renderOutreachEmail({
  leadId: "contract-test-lead",
  businessName: "Example HVAC",
  ownerName: "<script>alert(1)</script>",
  emailSentCount: 0,
});
check("outreach includes unsubscribe URL", rendered.html.includes("/api/email/unsubscribe?token="));
check("recipient name is HTML escaped", !rendered.html.includes("<script>"));
const edited = emailTemplates.renderEditedOutreachEmail({
  leadId: "edited-message",
  emailNum: 1,
  subject: "My approved subject",
  messageText: "My approved message\n\n<script>alert(1)</script>",
});
check("edited email preserves approved subject and message", edited.subject === "My approved subject" && edited.bodyText.includes("My approved message"));
check("edited email protects HTML and compliance footer", !edited.html.includes("<script>") && edited.bodyText.includes(emailTemplates.COMPANY_MAILING_ADDRESS) && edited.bodyText.includes("/api/email/unsubscribe?token="));
const ownershipFollowup = emailTemplates.renderOutreachEmail({
  leadId: "service-wizard",
  businessName: "Service Wizard",
  ownerName: "Sam",
  emailSentCount: 1,
  followUp: "recommended_follow_up",
});
check("followup uses the honest software ownership message", ownershipFollowup.bodyText.includes("what you pay every month") && ownershipFollowup.bodyText.includes("own none of it at the end"));
check("outbound copy contains no unsupported case study claim", [0, 1, 2].every(emailSentCount => {
  const message = emailTemplates.renderOutreachEmail({ leadId: "claim-check", businessName: "Example HVAC", emailSentCount });
  return !/Austin|35%|case study/i.test(message.bodyText);
}));
check("followup includes the configured postal address", ownershipFollowup.bodyText.includes(emailTemplates.COMPANY_MAILING_ADDRESS));
check("every message identifies Peter Quinn as owner", [0, 1, 2].every(emailSentCount => {
  const message = emailTemplates.renderOutreachEmail({ leadId: "identity-check", businessName: "Example HVAC", emailSentCount });
  return message.bodyText.includes("Peter Quinn") && message.bodyText.includes("Owner, Full Stack Services LLC") && message.bodyText.includes("fullstackservicesllc.net");
}));
check("followup is independent of AI draft text", !ownershipFollowup.bodyText.includes("recommended_follow_up"));
const dueFrom = new Date("2026-08-18T16:00:00.000Z");
check("followup waits exactly three days", emailSequence.nextFollowUpAt(dueFrom) === "2026-08-21T16:00:00.000Z");
check("manual Email Workspace allows 100 sends", emailSequence.MANUAL_SEND_CAP === 100);
const evidenceFacts = researchEvidence.buildResearchFacts({ address: "Mesa, AZ", city: "Mesa", state: "AZ", industry: "Landscaping", technologies: "Shopify" });
check("research address removes duplicate city values", researchEvidence.cleanResearchAddress({ address: "Mesa, AZ", city: "Mesa", state: "AZ" }) === "Mesa, AZ");
check("website technology is not labeled operating software", evidenceFacts.find(f => f.field_name === "website_technologies")?.label === "Website technology" && evidenceFacts.find(f => f.field_name === "current_software")?.certainty === "not_found");
check("single source research is not labeled verified", evidenceFacts.find(f => f.field_name === "industry")?.certainty === "single_source");
check("invalid Firecrawl credentials fall back without inventing evidence", invalidResearchFallback?.provider === "deterministic"
  && !invalidResearchFallback.observations.some(item => item.signal === internetIntelligence.OUTREACH_FACT_SIGNAL)
  && Boolean(invalidResearchFallback.warning?.includes("Firecrawl")));
check("Firecrawl auth failure opens cooldown rather than repeating provider requests", invalidResearchRepeatDidNotCallProvider);
check("direct website research rejects private and reserved IPv4 ranges", ["127.0.0.1", "10.1.2.3", "192.168.1.1", "169.254.2.3", "224.0.0.1"].every(ip => !internetIntelligence.isPublicIpv4(ip))
  && internetIntelligence.isPublicIpv4("8.8.8.8"));
const internetScores = internetIntelligence.scoreInternetIntelligence([
  { category: "hiring", signal: "Now hiring technicians", value: "Three openings", sourceLabel: "Careers", sourceUrl: "https://example.com/careers", observedAt: new Date().toISOString(), confidence: "high", growthDirection: 1 },
  { category: "expansion", signal: "New location", value: "Opened a second branch", sourceLabel: "News", sourceUrl: "https://example.com/news", observedAt: new Date().toISOString(), confidence: "medium", growthDirection: 1 },
], { business_name: "Example HVAC", website: "example.com", google_review_count: 250, technologies: "CallRail" });
check("internet intelligence separates footprint from growth", internetScores.footprintScore > 0 && internetScores.momentumScore >= 25 && internetScores.momentumLabel === "growing");
const matchedIdentity = internetIntelligence.identityMatch(
  { business_name: "Example HVAC", website: "examplehvac.com", city: "Mesa", state: "AZ", phone: "602-555-0199" },
  { title: "Example HVAC", description: "Serving Mesa AZ. Call 602-555-0199", url: "https://www.bbb.org/example-hvac" },
);
const rejectedIdentity = internetIntelligence.identityMatch(
  { business_name: "Example HVAC", city: "Mesa", state: "AZ" },
  { title: "Example Plumbing", description: "A company in Boston MA", url: "https://example.org" },
);
check("internet research accepts matched companies and rejects namesakes", matchedIdentity.accepted && matchedIdentity.score >= 40 && !rejectedIdentity.accepted);
const placeholderWebsiteIdentity = internetIntelligence.identityMatch(
  { business_name: "Unrelated Arizona Business", website: "null" },
  { title: "Null Research Result", description: "No matching company details", url: "https://null/" },
);
const placeholderWebsiteScore = internetIntelligence.scoreInternetIntelligence([], {
  business_name: "No Website LLC", website: "null",
});
check("placeholder website values cannot create domain matches or footprint score", !placeholderWebsiteIdentity.accepted && placeholderWebsiteScore.footprintScore === 0);
let placeholderResearch = null;
try {
  for (const name of providerEnvNames) delete process.env[name];
  placeholderResearch = await internetIntelligence.researchInternetPresence({ business_name: "No Website LLC", website: "null" });
} finally {
  for (const name of providerEnvNames) {
    if (originalProviderEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalProviderEnv[name];
  }
}
check("placeholder website research never persists a synthetic https://null source", placeholderResearch?.provider === "deterministic"
  && !placeholderResearch.observations.some(item => item.sourceUrl === "https://null" || item.value === "null"));
const corroborated = internetIntelligence.corroborateObservations([
  { category: "hiring", signal: "Hiring activity", value: "Hiring technicians", sourceLabel: "Careers", sourceUrl: "https://example.com/careers", observedAt: new Date().toISOString(), confidence: "medium", growthDirection: 1 },
  { category: "hiring", signal: "Hiring activity", value: "Hiring technicians", sourceLabel: "Jobs", sourceUrl: "https://jobs.example.org/example", observedAt: new Date().toISOString(), confidence: "medium", growthDirection: 1 },
]);
check("two independent sources corroborate an internet fact", corroborated.every(item => item.evidenceType === "verified" && item.corroborationCount === 2));
check("extracted facts persist once per retrieved, identity-matched citation", (() => {
  const fact = {
    fact: "Example HVAC is hiring two service technicians for its Mesa location.",
    sourceUrl: "https://jobs.example.net/example-hvac",
    sourceUrls: ["https://jobs.example.net/example-hvac", "https://news.example.org/example-hvac", "https://not-retrieved.example.com/fake"],
    category: "hiring", growthDirection: 1, provider: "test",
  };
  const pages = [
    { url: "https://jobs.example.net/example-hvac", title: "Example HVAC" },
    { url: "https://news.example.org/example-hvac", title: "Example HVAC" },
  ];
  const observations = internetIntelligence.observationsFromExtractedFact(
    { business_name: "Example HVAC" }, fact, pages, new Date().toISOString(),
  );
  const verified = internetIntelligence.corroborateObservations(observations);
  return observations.length === 2 && verified.every(item => item.evidenceType === "verified" && item.corroborationCount === 2)
    && !observations.some(item => item.sourceUrl.includes("not-retrieved"));
})());
const groundedEmail = emailTemplates.renderOutreachEmail({ leadId: "grounded", businessName: "Example HVAC", emailSentCount: 0, verifiedDetail: "The company is hiring three technicians." });
// Regex sentence-matching cannot produce an outreach-grade fact, so the detail
// selector returns nothing and every caller falls back to the generic opener.
// The renderer keeps working with a supplied detail so flipping the flag back
// on once real extraction exists needs no template change.
check("keyword-matched observations are never offered to outreach", (() => {
  const wellFormed = internetIntelligence.corroborateObservations([
    { category: "expansion", signal: "Expansion activity", value: "They opened a second location in Mesa to serve the east valley.", sourceLabel: "News", sourceUrl: "https://news.example.com/a", observedAt: new Date().toISOString(), confidence: "high", growthDirection: 1 },
    { category: "expansion", signal: "Expansion activity", value: "They opened a second location in Mesa to serve the east valley.", sourceLabel: "Blog", sourceUrl: "https://blog.example.org/b", observedAt: new Date().toISOString(), confidence: "high", growthDirection: 1 },
  ]);
  return wellFormed.every((o) => o.evidenceType === "verified") &&
    internetIntelligence.verifiedOutreachDetail(wellFormed) === undefined;
})());
const factExtraction = await import(`file://${path.join(out, "fact-extraction.js")}`);
check("an LLM-extracted fact is offered to outreach", (() => {
  const fact = "Example HVAC is hiring two service technicians for its Mesa location.";
  return internetIntelligence.verifiedOutreachDetail([
    { category: "hiring", signal: factExtraction.OUTREACH_FACT_SIGNAL, value: fact,
      sourceLabel: "Verified by Gemini", sourceUrl: "https://example.com/careers",
      observedAt: new Date().toISOString(), confidence: "high", growthDirection: 1 },
  ]) === fact;
})());
check("extraction rejects boilerplate, slogans and unnamed facts", (() => {
  const name = "Indoor Comfort Supply";
  const junk = [
    "Here are some links to leave us recommendations and reviews.",
    "We handle each job with the same level of expertise and care every time.",
    "Indoor Comfort Supply - 99 Reviews - Retail in Phoenix, AZ - Birdeye",
    "They opened a second location in Mesa to serve the east valley this spring.",
  ];
  const good = "Indoor Comfort Supply opened a second location in Mesa this spring.";
  return junk.every((v) => !factExtraction.factLooksUsable(v, name)) && factExtraction.factLooksUsable(good, name);
})());
check("extraction has its own provider chain including Kablewy",
  read("lib/ai-providers.ts").includes("EXTRACTION_PROVIDERS") && read("lib/ai-providers.ts").includes('defaults: ["Gemini", "Ollama", "Groq", "Kablewy", "Anthropic", "Kimi"]'));
check("extraction is allowed to answer none",
  read("lib/fact-extraction.ts").includes('{"fact": null}') && read("lib/fact-extraction.ts").includes("Returning null is the correct answer"));
check("the renderer still supports a detail once extraction is real",
  groundedEmail.bodyText.includes("Noticed this about"));
// The Firecrawl pipeline shipped callable only from the manual research page,
// so lead_internet_observations stayed empty through 352 sends and every
// automated email used the generic opener. A scheduled caller must exist.
check("verified means two independent sources, not one confident scrape",
  read("lib/internet-intelligence.ts").includes('evidenceType: count >= 2 ? "verified" : "single_source"'));
const researchCronRoute = read("app/api/cron/research-leads/route.ts");
check("research POST uses the same owner pause gate as scheduled GET",
  (researchCronRoute.match(/withAutomationRun\("research-leads"/g) || []).length === 2 &&
  researchCronRoute.includes('req, () => run(req)'));
check("controlled research reprocessing is secret-gated and bounded",
  researchCronRoute.includes('req.method === "POST" && body.forceRefresh === true') &&
  researchCronRoute.includes('Math.min(25, Math.floor(requestedBatch))') &&
  researchCronRoute.includes('researchLeadsBatch(batchSize, 100_000, forceRefresh)'));
check("only a complete sentence can be pasted into outreach", (() => {
  const junk = ["REMOVEDcame out and did an excellent job on couple of neglected issues",
    "SKILLED HVAC PROFESSIONALS YOU CAN TRUST IN YOUR HOME We understand th",
    "Whether it is a minor adjustment to get your system running smoothly or"];
  const good = "They opened a second location in Mesa to serve the east valley this spring.";
  return junk.every((v) => !internetIntelligence.usableOutreachDetail(v)) && internetIntelligence.usableOutreachDetail(good);
})());
// Supply, not the send cap, was the binding constraint: 9 enrichment attempts
// a day against 126 leads holding a website but no email address.
const enrichLib = read("lib/enrich.ts");
// The numbers are read, not pinned: the batch size is tuned as the scraper gets
// faster, and pinning a literal made a throughput improvement fail the build.
// What must hold is the shape — a real batch, and a deadline strictly under the
// route's own ceiling so the loop stops before the platform kills it.
const enrichRoute = read("app/api/cron/enrich-leads/route.ts");
const enrichBatch = Number(/enrichLeadsBatch\(batchSize = (\d+)/.exec(enrichLib)?.[1]);
const routeBatch = Number(/Number\(body\.batchSize\) \|\| (\d+)/.exec(enrichRoute)?.[1]);
const enrichDeadline = Number((/deadlineMs = ([\d_]+)/.exec(enrichLib)?.[1] || "").replace(/_/g, ""));
const enrichCeiling = Number((/maxDuration = ([\d_]+)/.exec(enrichRoute)?.[1] || "").replace(/_/g, "")) * 1000;
check("enrichment works a real batch, not three leads a day",
  enrichBatch >= 12 && routeBatch >= 12 && routeBatch === enrichBatch);
check("enrichment isolates website-backed prospects from Firecrawl search failures",
  enrichLib.includes('const websiteBackedQuery = () => baseQuery().not("website", "is", null).neq("website", "")') &&
  (enrichLib.match(/websiteBackedQuery\(\)/g) || []).length >= 2 &&
  enrichLib.includes("!hasVerifiedContactBasis(lead.contact_basis)"));
check("a bigger enrichment batch cannot outrun the route budget",
  enrichDeadline > 0 && enrichCeiling > 0 && enrichDeadline < enrichCeiling &&
  enrichLib.includes("Date.now() - startedAt > deadlineMs"));

// Finding the address is the whole supply problem: 17 of 20 live sites with a
// published address returned nothing to a `$("body").text()` scan.
const extractor = read("lib/email-extract.ts");
check("email extraction reads the markup, not just body text",
  read("app/api/scrape-phone/route.ts").includes("bestEmail(html, siteHost)") &&
  extractor.includes("data-cfemail") && extractor.includes("cdn-cgi/l/email-protection"));
check("a vendor's address is never mailed as the prospect",
  extractor.includes("belongsToBusiness") && extractor.includes("CONSUMER_PROVIDERS"));
// A test that can dirty the database it tests is a hazard: run bare, this one
// left a lead, two outbox rows and an audit entry in production.
const outboxTest = read("scripts/outbox-database-test.sql");
check("the outbox database test cannot commit its own fixtures",
  /^--[\s\S]*?\bbegin;/m.test(outboxTest) && outboxTest.trimEnd().endsWith("rollback;"));

// Merging on a shared phone would delete real people: five producers at one
// agency publish one office number.
const dedupeLib = read("lib/insurance/dedupe.ts");
check("a shared office number alone never merges two records",
  dedupeLib.includes("sameName(record.name, other.name)") && dedupeLib.includes('reason: "phone and name"'));
// A formatted phone contains PostgREST filter grammar. Built into an `.or()`
// it matched nothing and reported no error, so phone deduplication was dead.
check("duplicate lookup never builds a filter out of a phone number",
  !/\.or\(`email\.eq/.test(read("lib/insurance/pipeline.ts")) &&
  read("lib/insurance/pipeline.ts").includes('.eq("email", email)'));
// Gating the duplicate check on what the scrape just returned meant a record
// that already held an address was never compared to anything.
check("a record already holding contact details is still checked for duplicates",
  read("lib/insurance/pipeline.ts").includes("const knownEmail = email || prospect.email") &&
  read("lib/insurance/pipeline.ts").includes("if (knownEmail || knownPhone)"));
check("a merged record is linked, not deleted",
  read("supabase/migrations/021_insurance_duplicates.sql").includes("duplicate_of uuid references") &&
  read("lib/insurance/pipeline.ts").includes("duplicate_of: keep.id"));
check("a merged record can never be mailed",
  read("supabase/migrations/021_insurance_duplicates.sql").includes("Recipient was merged into another record") &&
  read("app/api/crm/insurance/workspace/route.ts").includes("insurance_workspace_prospects") &&
  /function public\.insurance_workspace_prospects[\s\S]*?p\.duplicate_of is null/.test(read("supabase/migrations/023_insurance_bilingual_priority.sql")));

// A placeholder score is not a judgment, and for 24 leads it was also a dead
// end: the anti-join skips them (they have a summary) and the sender skips them
// (an exact 50 is unevaluated), so nothing ever looked at them again.
const scoringCron = read("app/api/cron/process-discovered-leads/route.ts");
check("a placeholder score is re-scored, not left forever",
  scoringCron.includes("FALLBACK_PAIN_POINT") && scoringCron.includes("FALLBACK_SCORE") &&
  read("lib/ai-scoring.ts").includes("export const FALLBACK_PAIN_POINT"));
// Scoring remains non-sendable. The owner-authorized unattended database policy
// is the only automated transition into the sender's queue.
const scoreFn = read("supabase/migrations/034_owner_approval_before_outreach.sql");
const autoOutreachFn = read("supabase/migrations/035_owner_authorized_automatic_outreach.sql");
check("database scoring remains non-sendable until owner-authorized unattended qualification",
  scoreFn.includes("new_state := 'Scored'") && !scoreFn.includes("new_state := 'Ready for Outreach'") &&
  autoOutreachFn.includes("authorize_automated_outreach") &&
  autoOutreachFn.includes("corroboration_count, 0) >= 2") &&
  read("lib/automation.ts").includes('const nextStatus = contactReady ? "Scored" : "Needs Data"') &&
  read("lib/automation.ts").includes("supabase.rpc(\"authorize_automated_outreach\""));

const readinessMigration = read("supabase/migrations/032_outreach_readiness_and_backlog.sql");
check("legacy outreach records are prioritized and incomplete readiness is audited", readinessMigration.includes("outreach_priority") && readinessMigration.includes("last_outreach_skip_reason") && readinessMigration.includes("Needs Data"));
check("readiness migration writes valid audit actors", !readinessMigration.includes("'system'") && readinessMigration.includes("'automation'"));
check("database scoring requires email, verified source and clean suppression state", readinessMigration.includes("contact_basis") && readinessMigration.includes("opt_out") && readinessMigration.includes("complained"));
check("prospect screening migration is present and never promotes to send-ready", read("supabase/migrations/033_bounded_prospect_screening.sql").includes("screen_prospect_batch") && !read("supabase/migrations/033_bounded_prospect_screening.sql").includes("update public.leads set status"));
check("a public-source contact basis is accepted", contactBasis.hasVerifiedContactBasis("Business email published on https://example.com"));
check("generic B2B wording is not accepted as contact-source evidence", !contactBasis.hasVerifiedContactBasis("public business listing, B2B outreach"));
check("website-less priority records use identity-matched existing research", read("lib/enrich.ts").includes("outreach_priority") && read("lib/enrich.ts").includes("discoverOfficialBusinessWebsite"));
check("scoring uses bounded three-record invocations and closes stale runs", scoringCron.includes("const BATCH = 3") && scoringCron.includes("staleRunsMarkedFailed") && scoringCron.includes("authorize_automated_outreach"));
check("incomplete contacts are held instead of retired", read("lib/automation.ts").includes("incompleteHeld") && !read("lib/automation.ts").includes("incompleteToDelete"));
check("outreach skip reasons are stored on the lead record", read("lib/automation.ts").includes("last_outreach_skip_reason") && read("app/api/admin/all-leads/route.ts").includes("last_outreach_skip_reason"));
check("email enrichment replaces an empty or generic contact basis with its website source",
  enrichLib.includes("(!existingBasis || /^") &&
  enrichLib.includes("emailForEvidence.toLowerCase() === scrapedEmail.toLowerCase()") &&
  enrichLib.includes("updates.contact_basis = `Business email published on ${lead.website}`"));
check("contacts needing source verification are prioritized for enrichment",
  enrichLib.includes("const aNeedsSource = Boolean(String(a.email || \"\").trim())") &&
  enrichLib.includes("const bNeedsSource = Boolean(String(b.email || \"\").trim())") &&
  enrichLib.includes("aNeedsSource ? -1 : 1"));
check("enrichment refreshes persistent eligibility reasons after data changes",
  enrichLib.includes('updates.last_outreach_skip_reason = "missing_email"') &&
  enrichLib.includes('updates.last_outreach_skip_reason = "contact_basis_unverified"') &&
  enrichLib.includes('updates.last_outreach_skip_reason = !summary') &&
  enrichLib.includes('"score_missing"') && enrichLib.includes('"score_below_threshold"'));
check("the final outbox boundary enforces contact-source eligibility", read("lib/email-outbox.ts").includes("hasVerifiedContactBasis(lead.contact_basis)"));
const previousAppUrl = process.env.NEXT_PUBLIC_APP_URL;
const previousVercelUrl = process.env.VERCEL_URL;
const previousNodeEnv = process.env.NODE_ENV;
delete process.env.NEXT_PUBLIC_APP_URL;
process.env.VERCEL_URL = "crm.example.invalid";
process.env.NODE_ENV = "production";
check("production internal calls resolve to the deployed origin", serverAppOrigin.serverAppOrigin() === "https://crm.example.invalid");
delete process.env.VERCEL_URL;
let productionOriginFailedClosed = false;
try { serverAppOrigin.serverAppOrigin(); } catch { productionOriginFailedClosed = true; }
check("production internal calls never silently fall back to localhost", productionOriginFailedClosed);
if (previousAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL; else process.env.NEXT_PUBLIC_APP_URL = previousAppUrl;
if (previousVercelUrl === undefined) delete process.env.VERCEL_URL; else process.env.VERCEL_URL = previousVercelUrl;
if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;

check("a blocked page is retried as a real navigation before being written off",
  read("app/api/scrape-phone/route.ts").includes("NAVIGATION_HEADERS") &&
  read("app/api/scrape-phone/route.ts").includes("alternateHost"));
// Measured: enrichment plus research in one route finished at 137s against a
// 120s ceiling, because a deadline only stops another lead being *started*.
check("research is its own stage, not a passenger on enrichment",
  read("app/api/cron/research-leads/route.ts").includes("researchLeadsBatch") &&
  !read("app/api/cron/enrich-leads/route.ts").includes("researchLeadsBatch"));
check("one slow lead cannot consume the research route",
  read("lib/lead-research.ts").includes("PER_LEAD_TIMEOUT_MS = 70_000") &&
  read("lib/lead-research.ts").includes("Promise.race"));
// Research uses a conservative bounded pool rather than a 45s cutoff that
// clamped every 70s lead to one sequential claim.
check("research claims only the candidates its bounded worker pool starts",
  read("lib/lead-research.ts").includes("researchClaimSize(batchSize, concurrency)") &&
  read("lib/lead-research.ts").includes("mapWithConcurrency(due, concurrency") &&
  read("lib/research-worker-pool.mjs").includes("MAX_RESEARCH_CONCURRENCY = 5"));
check("scheduled discovery asks for a full batch",
  read("app/api/cron/discover-leads/route.ts").includes("limit: 25"));
check("status reports what is mailable, not just what is qualified",
  read("app/api/admin/status/route.ts").includes("mailableNow") &&
  read("app/api/admin/status/route.ts").includes("readyAwaitingEmail"));

// Unattended only works if a broken run reaches a human the same day.
const digest = read("app/api/cron/daily-digest/route.ts");
check("the digest reads automation run health", digest.includes('from("automation_runs")') && digest.includes("failedRuns"));
check("a run that died mid-execution is treated as a failure", digest.includes('r.status === "running"') && digest.includes("stalledRuns"));
check("a failing pipeline changes the subject line", digest.includes("CRM ALERT"));
check("silence with mailable leads is itself an alert",
  digest.includes("mailableNow") && digest.includes("nothing sent with"));
check("a broken pipeline is never reported as a quiet day",
  digest.includes("d.quiet && !healthBanner"));
// middleware.ts exempts /api/cron, so an unguarded verb on any cron route is
// world-callable. research-leads shipped with an unauthenticated POST that also
// bypassed the pause gate; this sweeps every route so it cannot happen again.
for (const dir of fs.readdirSync("app/api/cron", { withFileTypes: true }).filter((d) => d.isDirectory())) {
  const route = read(`app/api/cron/${dir.name}/route.ts`);
  if (!route.includes("export async function POST")) continue;
  const guarded = route.includes("CRON_SECRET") && route.includes("Unauthorized");
  check(`cron POST requires the secret: ${dir.name}`, guarded);
}
check("internet research runs on a schedule, not only by hand",
  read("app/api/cron/research-leads/route.ts").includes("researchLeadsBatch") &&
  read(".github/workflows/cron.yml").includes("routes=research-leads"));
check("automated research saves observations and intelligence",
  read("lib/lead-research.ts").includes('from("lead_internet_observations").insert') &&
  read("lib/lead-research.ts").includes('from("lead_internet_intelligence").upsert'));
check("research worker reaches the website fallback without Firecrawl credentials",
  !read("lib/lead-research.ts").includes("isFirecrawlConfigured()") &&
  read("lib/internet-intelligence.ts").includes("directCompanyWebsiteResearch"));
check("research can qualify prospects before contact data exists",
  !read("lib/lead-research.ts").includes('.not("email", "is", null)') &&
  read("supabase/migrations/033_bounded_prospect_screening.sql").includes("when c.target_market and c.arizona then 'arizona_target_research'") &&
  read("supabase/migrations/033_bounded_prospect_screening.sql").includes("nullif(btrim(l.email), '') is null"));
check("scheduled research prioritizes target trades and deduplicates businesses",
  read("lib/lead-research.ts").includes("dedupeResearchCandidates") &&
  read("lib/lead-research.ts").includes('rpc("claim_prospect_research_batch"') &&
  read("lib/lead-research.ts").includes("researchClaimSize(batchSize, concurrency)") &&
  read("supabase/migrations/033_bounded_prospect_screening.sql").includes("q.disposition = 'arizona_target_research'"));
check("manual cloud research drains a bounded owner-requested batch",
  read(".github/workflows/cron.yml").includes("research_batch_size") &&
  read(".github/workflows/cron.yml").includes('ROUTE" = "research-leads"') &&
  read(".github/workflows/cron.yml").includes("TOTAL_RESEARCHED"));
check("scheduled research saves identity, sources, hypotheses, service fit and next action",
  read("lib/lead-research.ts").includes("buildOperationalResearchFacts") &&
  read("lib/lead-research.ts").includes('from("lead_research_facts").upsert') &&
  read("lib/lead-research.ts").includes("scheduled_recommended_next_action") &&
  read("lib/lead-research.ts").includes("scheduled_relevant_service"));
check("research evidence quality is distinct from queue execution completion",
  read("lib/lead-research.ts").includes("classifyResearchQuality") &&
  read("lib/lead-research.ts").includes('field_name: "research_evidence_quality"') &&
  read("lib/lead-research.ts").includes("partial: number") &&
  read("lib/lead-research.ts").includes("noEvidence: number") &&
  read("app/api/crm/research-center/route.ts").includes("research_quality: persistedQuality") &&
  read("app/api/crm/research-center/route.ts").includes('field_name === "research_evidence_quality"'));
check("public workflow hypotheses are explicitly unverified and do not unlock automatic claims",
  read("lib/lead-research.ts").includes("Public evidence does not establish that the business has a problem") &&
  read("lib/acquisition-qualification.ts").includes('observation.evidence_type || observation.evidenceType'));
check("empty research is retried sooner than sourced results",
  read("supabase/migrations/033_bounded_prospect_screening.sql").includes("then interval '7 days' else interval '30 days'") &&
  read("supabase/migrations/033_bounded_prospect_screening.sql").includes("No specific public operational signal"));
check("business-owned websites are researched even when search snippets omit identity",
  read("lib/internet-intelligence.ts").includes("Always include the business's declared website") &&
  read("lib/internet-intelligence.ts").includes("customer portal OR dispatch"));
check("provider-wide failures fall back to capped public search and stop repeated Firecrawl auth attempts",
  read("lib/internet-intelligence.ts").includes("successfulSearches === 0") &&
  read("lib/internet-intelligence.ts").includes("existing capped public-search fallback") &&
  read("lib/internet-intelligence.ts").includes("firecrawlCooldownUntil"));
check("Firecrawl supports deployment and key rotation env names", read("lib/internet-intelligence.ts").includes("FIRECRAWL_API_KEY") && read("lib/internet-intelligence.ts").includes("FIRE_CRAWL_API_KEY") && read("lib/internet-intelligence.ts").includes("FIRECRAWL_API_KEYS"));
check("internet observations are dated and append-only", read("supabase/migrations/014_internet_intelligence.sql").includes("observed_at") && !read("supabase/migrations/014_internet_intelligence.sql").includes("unique(lead_id"));

const stats = leadStats.computeLeadDashboardStats([
  { status: "Call Needed", phone: "6025550100" },
  { status: "Booked", meeting_booked: true },
  { status: "Onboarding Sent", meeting_booked: true },
  { status: "Onboarding Completed", meeting_booked: true },
]);
check("opened/call-priority lead counted", stats.callQueue === 1);
check("completed onboarding excluded from pending queue", stats.onboarding === 2);

const vercel = JSON.parse(read("vercel.json"));
const workflow = read(".github/workflows/cron.yml");
check("Vercel-native crons disabled", !Object.hasOwn(vercel, "crons"));
for (const route of ["discover-leads", "screen-prospects", "enrich-leads", "research-leads", "process-discovered-leads", "automation",
  "process-followups", "poll-replies", "daily-digest", "insurance-pipeline"]) {
  check(`GitHub schedule maps: ${route}`, workflow.includes(`routes=${route}`));
}
check("automatic schedule trigger is disabled", !/^  schedule:/m.test(workflow) && !workflow.includes("cron:"));
check("manual workflow_dispatch remains enabled", /^  workflow_dispatch:/m.test(workflow));
const dispatchOptions = workflow.match(/workflow_dispatch:[\s\S]*?options:\s*\[([^\]]+)\]/)?.[1] ?? "";
check("manual workflow_dispatch keeps every CRM route",
  ["discover-leads", "screen-prospects", "enrich-leads", "research-leads", "process-discovered-leads", "automation",
    "process-followups", "poll-replies", "daily-digest", "insurance-pipeline"]
    .every((route) => dispatchOptions.split(",").map((value) => value.trim()).includes(route)));

// The page still lists each stage; automatic firing is disabled, so the
// contract now requires workflow_dispatch to keep that stage available by hand.
const scheduleLib = read("lib/automation-schedule.ts");
for (const [stage] of [
  ["discover-leads"], ["screen-prospects"], ["enrich-leads"],
  ["research-leads"], ["process-discovered-leads"],
  ["automation"], ["daily-digest"],
  ["insurance-pipeline"],
]) {
  check(`manual workflow_dispatch keeps route: ${stage}`,
    dispatchOptions.split(",").map((value) => value.trim()).includes(stage) &&
    scheduleLib.includes(`stage: "${stage}"`));
}
// A stage that failed at 21:31 and has succeeded twice since is working. Alarming
// on any failure in 24h trains the reader to ignore the banner.
check("a stage is only failing if its most recent run failed",
  read("app/api/crm/automation/route.ts").includes("const broken = Boolean(last) && (last.status === \"failed\" || isStale(last))") &&
  read("app/api/crm/automation/route.ts").includes("brokenStages: stages.filter((s) => s.broken)"));
check("a stage that recovered is noted, not alarmed",
  read("app/api/crm/automation/route.ts").includes("recoveredStages") &&
  read("app/crm/automation/page.tsx").includes("since recovered"));
// force-dynamic does not stop Next caching supabase-js's own fetch. The
// automation route served enabled=false for minutes after the flag was set
// true — reporting the system paused while it was sending.
for (const name of ["automation", "reports", "suppressed", "call-queue", "research-center", "bookings", "replies", "workspace", "onboarding-queue"]) {
  const route = read(`app/api/crm/${name}/route.ts`);
  check(`read route is never served stale: ${name}`,
    route.includes('cache: "no-store"') && route.includes('fetchCache = "force-no-store"'));
}
// A previous commit had to correct ARCHITECTURE.md "where it described things
// that are not live". Documentation drift is not cosmetic here: an AI agent
// working on this repo reads it as fact. Guard the claims that go stale.
const architecture = read("ARCHITECTURE.md");
for (const dir of fs.readdirSync("app/api/cron", { withFileTypes: true }).filter((d) => d.isDirectory())) {
  check(`ARCHITECTURE documents the ${dir.name} stage`, architecture.includes(dir.name));
}
check("ARCHITECTURE names the current migration",
  architecture.includes(fs.readdirSync("supabase/migrations").sort().pop().slice(0, 3)));
check("ARCHITECTURE no longer claims open tracking is unconfigured",
  !architecture.includes("has never been set up") && architecture.includes("Open and click tracking are enabled"));
check("README no longer says the pipeline is HVAC only",
  !read("README.md").includes("(HVAC only)"));
check("the automation page leads with state, not settings",
  read("app/crm/automation/page.tsx").includes("Start automation") &&
  read("app/crm/automation/page.tsx").includes("Pause automation"));
check("turning automation on is confirmed first",
  read("app/crm/automation/page.tsx").includes("window.confirm"));
check("the panel reports stage health instead of raw JSON",
  read("app/api/crm/automation/route.ts").includes("brokenStages") &&
  !read("app/crm/automation/page.tsx").includes("JSON.stringify(r.result"));

for (const file of ["lib/automation.ts", "lib/reply-actions.ts", "app/api/cron/process-followups/route.ts",
  "app/api/email/send-batch/route.ts"]) {
  check(`idempotency key used: ${file}`, read(file).includes("`crm-${lead.id}-"));
}

for (const file of ["app/api/cron/send-daily-emails/route.ts", "app/api/email/send-daily/route.ts",
  "app/api/email/bulk-ready/route.ts"]) {
  check(`legacy route disabled: ${file}`, read(file).includes("{ status: 410 }"));
}

const leadsPage = read("app/crm/leads/page.tsx");
check("Leads workspace has no browser Supabase client", !leadsPage.includes("@/lib/supabase") && !leadsPage.includes("supabase.from"));
check("anonymous database policies are removed", read("supabase/migrations/009_lock_down_anon.sql").includes('drop policy if exists "Allow all on leads"'));
const repliesPage = read("app/crm/replies/page.tsx");
const repliesRoute = read("app/api/crm/replies/route.ts");
check("processed replies cannot be classified twice", repliesPage.includes("!reply.action_completed") && repliesRoute.includes("action_completed"));
check("reply errors show the server detail", repliesPage.includes("data?.automationError"));
const callQueuePage = read("app/crm/call-queue/page.tsx");
const logCallRoute = read("app/api/crm/log-call/route.ts");
check("call workspace includes full lead preparation", callQueuePage.includes("Call Preparation") && callQueuePage.includes("Recent Calls") && callQueuePage.includes("Lead Notes"));
check("call outcome controls lead status", logCallRoute.includes("OUTCOME_STATUS") && logCallRoute.includes("next_follow_up_at"));
check("call workspace removes visible status hyphens", callQueuePage.includes('value.replaceAll("-", " ")'));
const emailWorkspace = read("app/crm/email-queue/page.tsx");
const emailQueueRoute = read("app/api/email/queue/route.ts");
const emailQueueAction = read("app/api/email/queue-action/route.ts");
check("email workspace sends only the selected lead", emailWorkspace.includes("leadId: selected.id") && emailWorkspace.includes("/api/email/send-batch"));
check("email workspace has focused responsive tabs", emailWorkspace.includes('type Tab = "message" | "research" | "history"') && emailWorkspace.includes("lg:grid-cols"));
check("email workspace shows manual send capacity", emailQueueRoute.includes("MANUAL_SEND_CAP") && emailQueueRoute.includes("remaining"));
check("owner approval queue supports a bounded read-only limit", emailQueueRoute.includes("request.url") && emailQueueRoute.includes("Math.min(requestedLimit, 25)"));
check("queue exposes only source-backed extracted outreach facts", emailQueueRoute.includes('item.signal === "Outreach fact (LLM verified)"') && emailQueueRoute.includes("researchEvidence"));
check("sales-opportunity export includes sourced facts for owner review", emailQueueRoute.includes("getSourcedOperationalEvidence({ ...lead, lead_internet_observations: observations }, summary || {})") && emailQueueRoute.includes("qualificationEvidence.length > 0") && emailQueueRoute.includes('query.get("qualifiedOnly") === "true"') && emailQueueRoute.includes("rendered.filter((lead: any) => lead.opportunityQualified)"));
check("email workspace actions are allowlisted", emailQueueAction.includes("ACTIONS.includes") && emailQueueAction.includes("do_not_contact"));
const researchCenter = read("app/crm/dm-queue/page.tsx");
const researchRoute = read("app/api/crm/research-center/route.ts");
const discoveryPipeline = read("lib/discovery-pipeline.ts");
check("Research Center never contacts a lead", !researchCenter.includes("send-batch") && !researchCenter.includes("mark-dm-sent"));
check("manual discovery has a hard result limit", discoveryPipeline.includes("Math.min(Number(options.limit) || 10, 25)"));
// The discovery controls moved out of dm-queue into their own component; this
// check followed the behaviour, not the old file path.
const discoveryPanel = read("app/crm/_components/ManualDiscoveryPanel.tsx");
check("manual discovery supports location and quality rules", discoveryPanel.includes("minimumRating") && discoveryPanel.includes("minimumReviews") && discoveryPanel.includes("requireWebsite"));
check("manual discovery applies an exact radius when coordinates resolve", discoveryPipeline.includes("geocodeSearchArea") && discoveryPipeline.includes("radiusMeters"));
// Overpass 429/502/503/504 are "busy, come back", not "no results". Every public
// mirror returned 502/504 simultaneously on 2026-08-24 and a single shot per
// mirror threw the whole OSM half of discovery away.
const discoverySources = read("lib/discovery-sources.ts");
check("Overpass retries a busy mirror", discoverySources.includes("BACKOFF_MS") && discoverySources.includes("TRANSIENT"));
check("Overpass retries are bounded by a wall-clock budget", discoverySources.includes("TOTAL_BUDGET_MS"));
check("a busy Overpass reports as temporary, not broken", discoverySources.includes("busy on every mirror right now"));
check("Overpass still degrades to empty rather than throwing", discoverySources.includes("return [];"));
check("selected AI research remains manual", researchCenter.includes("Run AI Research") && researchRoute.includes('action === "research"'));
check("research transfers are explicit", researchRoute.includes('action === "approve_email"') && researchRoute.includes('action === "move_calls"'));
check("internal research scraper uses the configured cron bearer credential", researchRoute.includes('Authorization: `Bearer ${cronSecret}`') && researchRoute.includes('const cronSecret = process.env.CRON_SECRET'));
check("production research scraper never falls back to localhost", !researchRoute.includes('|| \"http://localhost:3000\"') && researchRoute.includes('process.env.VERCEL_URL'));
check("research stores contact basis only when the exact business email is verified on its website", researchRoute.includes('lead.email.trim().toLowerCase() === scraped.email.trim().toLowerCase()') && researchRoute.includes('Business email published on ${lead.website}'));
check("Research Center returns and displays contact basis evidence", researchRoute.includes('contact_basis, contact_basis_logged_at') && researchRoute.includes('label: \"Contact basis\"'));
check("research findings preserve source review", researchCenter.includes("Open every source") && researchRoute.includes("sourceCandidates") && researchRoute.includes("new Map"));
check("research facts use explicit certainty levels", researchCenter.includes("Single source") && researchCenter.includes("AI inference") && researchCenter.includes("Not found"));
check("owner must confirm source review before email approval", researchRoute.includes("Review the listed sources") && researchCenter.includes("disabled={working || !researchReviewed}") && researchRoute.includes("researchReviewed !== true"));
check("research evidence migration exists", read("supabase/migrations/010_research_evidence.sql").includes("lead_research_facts"));
const unsubscribeRoute = read("app/api/email/unsubscribe/route.ts");
const workspaceRoute = read("app/api/crm/workspace/route.ts");
check("unsubscribe cancels pending outreach", read("lib/email-suppression-db.ts").includes('from("follow_up_tasks")') && read("lib/email-suppression-db.ts").includes('status: "cancelled"'));
check("suppressed leads cannot be restored through general edits", workspaceRoute.includes("Restore requires a dedicated reviewed action"));
check("suppressed leads cannot receive booking replies", read("lib/reply-actions.ts").includes('action: "suppressed_no_contact"'));
check("suppressed leads cannot be logged as calls", read("app/api/crm/log-call/route.ts").includes("suppressed and cannot be contacted"));

const selectedSendRoute = read("app/api/email/send-batch/route.ts");
check("lead Email tab requires a selected lead", selectedSendRoute.includes('const leadId = typeof body.leadId') && selectedSendRoute.includes('.eq("id", leadId)'));
check("legacy endpoint cannot silently bulk send", selectedSendRoute.includes("bulk sending is not available"));
check("selected-lead send uses manual daily cap", selectedSendRoute.includes("MANUAL_SEND_CAP") && selectedSendRoute.includes("phoenixDayStartIso"));
check("manual followup send closes its pending task", read("supabase/migrations/016_autonomous_outreach.sql").includes("task_type='send_' || item.message_type"));
check("selected-lead send rejects unsafe statuses", selectedSendRoute.includes('["Ready for Outreach", "Email 1 Sent", "Email 2 Sent", "Follow-Up Scheduled"]'));
// Was 'market !== "hvac"'. The outreach copy stopped naming a trade in 11a356d,
// so the gate became an allowlist in lib/outreach-markets.ts. What must hold is
// that a gate still exists and still fails closed — not that it names one trade.
const outreachMarkets = read("lib/outreach-markets.ts");
check("selected-lead send is restricted to approved markets", selectedSendRoute.includes("marketRejectionReason"));
check("named niches support optional configured market restrictions", outreachMarkets.includes("APPROVED_MARKETS.includes"));
check("a lead with no market is never mailed", outreachMarkets.includes("Boolean(market) &&"));
// The page counted six hardcoded terminal statuses, so it rendered 31 of 386
// leads: four sat at zero, "Dead" was absent, and the 169 in Ready for Outreach
// were invisible. It also drew the same numbers twice, as a bar block and then
// a table block directly beneath it.
const reportsApi = read("app/api/crm/reports/route.ts");
const reportsPage = read("app/crm/reports/page.tsx");
check("reports counts every status present in the data",
  reportsApi.includes("counts.set(status") && reportsApi.includes("!STAGE_ORDER.includes(s)"));
check("reports surfaces send performance, not just outcomes",
  reportsApi.includes("opened_at") && reportsApi.includes("replied_at") && reportsApi.includes("rates"));
check("reports states each number once",
  !reportsPage.includes("Table (same numbers, precise)") &&
  // The render site only. data.pipeline.map also appears computing the max,
  // which is arithmetic, not a second copy of the numbers on screen.
  reportsPage.split("data.pipeline.map((s) => (").length === 2);
check("reports uses the shared status colors",
  reportsPage.includes("getStatusStyle") && !reportsPage.includes("const BAR_COLOR"));
// A bounce kills an address, not a business. 24 leads sat at "Bad Email" with a
// phone on file and no opt-out or complaint, in no work queue at all.
const suppression = read("lib/suppression.ts");
const callQueue = read("app/api/crm/call-queue/route.ts");
check("suppression distinguishes a request to stop from a dead address",
  suppression.includes("isPermanentlySuppressed") && suppression.includes("isEmailSuppressed"));
check("only an opt-out or complaint blocks every channel",
  suppression.includes("Boolean(lead.opt_out) || Boolean(lead.complained)") &&
  suppression.includes('lead.status === EMAIL_FAILURE_STATUS'));
check("a bad address does not hide a working phone number",
  // The status list moved into lib/queue-definitions.ts when the dashboard and
  // the page were made to share one definition; the guarantee is unchanged.
  read("lib/queue-definitions.ts").includes("EMAIL_FAILURE_STATUS") &&
  callQueue.includes('.eq("complained", false)'));
check("suppressed list catches addresses rejected before any send",
  read("app/api/crm/suppressed/route.ts").includes("status.eq.${EMAIL_FAILURE_STATUS}"));
// The dashboard badge and the page it links to each defined their own queue.
// The call badge counted 2 of the page's 8 statuses; the email badge omitted
// "Follow-Up Scheduled", which send-batch mails. Both undercounted their page.
const queueDefs = read("lib/queue-definitions.ts");
const leadStatsSrc = read("lib/lead-stats.ts");
check("queue membership is defined once",
  queueDefs.includes("EMAIL_QUEUE_STATUSES") && queueDefs.includes("CALL_QUEUE_STATUSES"));
check("the dashboard counts what the queue pages list",
  leadStatsSrc.includes('from "@/lib/queue-definitions"') &&
  !leadStatsSrc.includes("const EMAIL_QUEUE_STATUSES = ["));
check("the queue routes use the shared definitions",
  read("app/api/crm/call-queue/route.ts").includes("CALL_QUEUE_STATUSES") &&
  read("app/api/email/queue/route.ts").includes("EMAIL_QUEUE_STATUSES"));
check("automation keeps its narrower send gate on purpose",
  read("lib/automation.ts").includes('const SENDABLE_STATUSES = ["Ready for Outreach", "Follow-Up Scheduled"]') &&
  queueDefs.includes("That narrowness is a safety property"));
// The research page is for filling contact gaps, yet it excluded every lead
// with a missing address — 153 at Ready for Outreach and 24 at Bad Email.
check("research lists leads that are actually missing data",
  read("app/api/crm/research-center/route.ts").includes("email.is.null") &&
  read("app/api/crm/research-center/route.ts").includes("TERMINAL_STATUSES"));
// The page listed leads and offered nothing to do about them, and recorded only
// that a lead was suppressed — never why. A full mailbox and an address that has
// never existed were stored identically and both retired the lead for good.
const suppressAction = read("app/api/crm/suppressed/action/route.ts");
const resendHook = read("app/api/webhooks/resend/route.ts");
check("a bounce records its type and diagnostic",
  resendHook.includes("bounce_type") && resendHook.includes("bounce_reason") &&
  read("supabase/migrations/017_suppression_reasons.sql").includes("suppression_kind"));
check("only a hard bounce condemns the address",
  resendHook.includes("mailbox full|over quota") && resendHook.includes('transient ? "transient" : "address"'));
check("the pre-send reason is stored on the lead, not just the audit log",
  read("lib/automation.ts").includes("suppression_reason: mailability.reason") &&
  read("app/api/cron/process-followups/route.ts").includes("suppression_reason: badAddress"));
check("a request to stop cannot be undone from the dashboard",
  suppressAction.includes("isPermanentlySuppressed(lead)") && suppressAction.includes("{ status: 409 }"));
check("only a temporary failure can be retried",
  suppressAction.includes('lead.suppression_kind !== "transient"'));
check("suppressed leads have somewhere to go",
  suppressAction.includes('"Call Needed"') && suppressAction.includes('action === "find_address"'));
check("manual queue excludes New leads", !read("app/api/email/queue/route.ts").includes('        "New",'));

// 57% of the list is a role inbox, so the reply that matters is the one least
// likely to come back from the address we mailed. Exact-address matching alone
// files an owner's personal reply as "no lead matches" and loses it.
const pollRoute = read("app/api/cron/poll-replies/route.ts");
check("reply matching falls back beyond the exact address",
  pollRoute.includes("findLeadForReply") && pollRoute.includes('matchedBy: "thread"') && pollRoute.includes('matchedBy: "domain"'));
check("a shared mail provider is never treated as identity",
  pollRoute.includes("PUBLIC_MAILBOX_DOMAINS") && pollRoute.includes('"gmail.com"') &&
  pollRoute.includes("!PUBLIC_MAILBOX_DOMAINS.has(domain)"));
check("an ambiguous domain or thread match is refused",
  pollRoute.includes("byDomain?.length === 1") && pollRoute.includes("leadIds.length === 1"));
check("Re:/Fwd: prefixes are stripped before thread matching",
  pollRoute.includes("normalizeSubject") && pollRoute.includes("(?:re|fw|fwd)"));
check("how a reply matched is recorded for audit", pollRoute.includes("matched by ${matchedBy}"));
check("reply polling fails when mailbox config is missing", read("app/api/cron/poll-replies/route.ts").includes("{ status: 503 }"));
check(
  "stored replies resume unfinished processing",
  read("app/api/cron/poll-replies/route.ts").includes("const stored = await storedReply(msg.id)") &&
    read("app/api/cron/poll-replies/route.ts").includes("await markReplyProcessed(msg.id)")
);
check("reply polling includes already-read messages", read("lib/graph-inbox.ts").includes("fetchRecentInbox") && !read("lib/graph-inbox.ts").includes("$filter=isRead eq false"));
check("processed replies are not acted on twice", read("app/api/cron/poll-replies/route.ts").includes('stored?.status === "processed"'));
check("failed mark-read can retry independently", read("app/api/cron/poll-replies/route.ts").includes("retryMarkRead"));
check(
  "Graph mark-read failures are surfaced",
  read("lib/graph-inbox.ts").includes("if (!res.ok)") &&
    read("lib/graph-inbox.ts").includes("Graph mark-read failed")
);
check("cron reports partial phase failures", read("app/api/cron/automation/route.ts").includes("failedPhases.length === 0 ? 200 : 500"));
check("follow-up cron reports per-task failures", read("app/api/cron/process-followups/route.ts").includes("results.errors.length === 0 ? 200 : 500"));
const followupRoute = read("app/api/cron/process-followups/route.ts");
check("follow-ups share the daily send cap", followupRoute.includes("DAILY_SEND_CAP") && followupRoute.includes("remainingToday"));
check("follow-ups reject unsafe addresses", followupRoute.includes("checkMailability(lead.email)"));
// A send Resend never delivered must not get a follow-up stacked on top of it.
check("follow-ups skip an undelivered previous touch", followupRoute.includes("previous email was never confirmed delivered"));
check("follow-ups skip after a provider failure", followupRoute.includes('lastTouch.status === "failed"'));
const resendWebhook = read("app/api/webhooks/resend/route.ts");
check("webhook handles a failed/suppressed send", resendWebhook.includes('case "email.failed"'));
// A re-run of the daily digest must not 500 and fail the cron workflow.
const digestRoute = read("app/api/cron/daily-digest/route.ts");
check("daily digest tolerates a repeat run", digestRoute.includes("alreadySent"));
check("daily digest only swallows idempotency errors", digestRoute.includes("if (!/idempotency key/i.test(message)) throw sendError;"));
check("suppressed send suppresses the lead", resendWebhook.includes("Failed-send suppression failed"));
// Terminal vs transient: "Bad Email" is a one-way door, so a rate limit or
// provider blip must never send a live prospect through it.
check("retryable provider failure does not condemn the lead", resendWebhook.includes("failed_retryable"));
// A DNS timeout must not be recorded as a dead prospect: "Bad Email" is
// terminal and nothing ever retries it.
check("follow-ups defer on transient DNS failure", followupRoute.includes("mailability.transient"));
check("selected-lead send defers on transient DNS failure", selectedSendRoute.includes("mailability.transient"));
check("follow-ups reject stale tasks", followupRoute.includes("Skipped stale task"));
check("follow-ups reject non-sequence statuses", followupRoute.includes("followUpStatuses.has(lead.status)"));

fs.rmSync(out, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
