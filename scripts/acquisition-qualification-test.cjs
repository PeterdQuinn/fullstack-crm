const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const moduleExports = {};
const source = fs.readFileSync("lib/acquisition-qualification.ts", "utf8");
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: moduleExports, URL });

const {
  getSourcedOperationalEvidence,
  hasSourcedOperationalNeed,
  getVerifiedOperationalEvidenceForAutomaticOutreach,
  hasVerifiedOperationalNeedForAutomaticOutreach,
} = moduleExports;
const observation = {
  signal: "Outreach fact (LLM verified)",
  evidence_type: "verified",
  value: "Desert Air Services is hiring two HVAC service technicians in Mesa, Arizona.",
  source_url: "https://desertair.example/careers",
  identity_score: 85,
  match_reasons: ["business name", "city/state"],
  corroboration_count: 2,
};
const summary = {
  main_pain_point: "Not established from supplied data",
  best_attack_angle: "Workflow implementation: discuss how hiring changes field-service handoffs.",
};

assert.equal(hasSourcedOperationalNeed({ lead_internet_observations: [observation] }, summary), true,
  "corroborated business evidence may become a discovery opportunity without pretending private pain is known");
assert.equal(getSourcedOperationalEvidence({ lead_internet_observations: [observation] }, summary)[0].value, observation.value);
assert.equal(hasSourcedOperationalNeed({ lead_internet_observations: [{ ...observation, evidence_type: "single_source", corroboration_count: 1 }] }, summary), true,
  "an identity-matched single-source fact may be staged for owner review while remaining unverified");
assert.equal(hasVerifiedOperationalNeedForAutomaticOutreach({ lead_internet_observations: [observation] }, summary), true,
  "corroborated high-identity evidence may advance automatically without per-lead approval");
assert.equal(getVerifiedOperationalEvidenceForAutomaticOutreach({ lead_internet_observations: [observation] }, summary)[0].value, observation.value);
assert.equal(hasVerifiedOperationalNeedForAutomaticOutreach({ lead_internet_observations: [{ ...observation, evidence_type: "single_source", corroboration_count: 1 }] }, summary), false,
  "single-source evidence stays reviewable but cannot authorize an unattended send");
assert.equal(hasVerifiedOperationalNeedForAutomaticOutreach({ lead_internet_observations: [{ ...observation, identity_score: 79 }] }, summary), false,
  "automated outreach requires a strong identity match");
assert.equal(hasVerifiedOperationalNeedForAutomaticOutreach({ lead_internet_observations: [{ ...observation, corroboration_count: 1 }] }, summary), false,
  "automated outreach requires at least two corroborating observations");
assert.equal(hasVerifiedOperationalNeedForAutomaticOutreach({ lead_internet_observations: [{ ...observation, source_url: "http://desertair.example/careers" }] }, summary), false,
  "automated outreach rejects non-HTTPS evidence");
assert.equal(hasSourcedOperationalNeed({ lead_internet_observations: [{ ...observation, identity_score: 20 }] }, summary), false,
  "identity mismatch does not pass the qualification gate");
assert.equal(hasSourcedOperationalNeed({ lead_internet_observations: [{ ...observation, match_reasons: ["industry"] }] }, summary), false,
  "an industry-only match is not business identity evidence");
assert.equal(hasSourcedOperationalNeed({ lead_internet_observations: [{ ...observation, source_url: "http://desertair.example/careers" }] }, summary), false,
  "non-HTTPS sources do not pass");
assert.equal(hasSourcedOperationalNeed({ lead_internet_observations: [observation] }, { ...summary, best_attack_angle: "Website redesign" }), false,
  "the proposed service must match Full Stack's actual offer");
assert.equal(hasSourcedOperationalNeed({ pain_point: "confirmed manual follow-up delays", lead_internet_observations: [observation] }, summary), false,
  "an unrelated business-confirmed pain cannot be substituted for public evidence");
assert.equal(hasSourcedOperationalNeed({ pain_point: observation.value, lead_internet_observations: [observation] }, { ...summary, main_pain_point: "A different model-generated description" }), true,
  "AI paraphrasing cannot veto the exact human-entered fact and matching source evidence");
assert.equal(hasSourcedOperationalNeed({ pain_point: observation.value, lead_internet_observations: [{ ...observation, value: "A different fact from the source that does not match the documented business need." }] }, summary), false,
  "the source itself must still match a documented need");

const releaseMigration = fs.readFileSync("supabase/migrations/034_owner_approval_before_outreach.sql", "utf8");
assert.match(releaseMigration, /new_state := 'Scored'/);
assert.doesNotMatch(releaseMigration, /new_state := 'Ready for Outreach'/,
  "database scoring must never authorize a send");
assert.match(releaseMigration, /owner approval required before outreach/i);
const scorePipeline = fs.readFileSync("lib/automation.ts", "utf8");
const automaticOutreachMigration = fs.readFileSync("supabase/migrations/035_owner_authorized_automatic_outreach.sql", "utf8");
assert.match(automaticOutreachMigration, /authorize_automated_outreach/,
  "owner authorization is represented by a database-enforced unattended policy");
assert.match(automaticOutreachMigration, /corroboration_count[\s\S]*?>= 2/);
assert.match(automaticOutreachMigration, /identity_score[\s\S]*?>= 80/);
assert.match(automaticOutreachMigration, /'AZ', 'ARIZONA'/);
assert.match(automaticOutreachMigration, /founding_tenant_id\(\)/);
assert.match(scorePipeline, /const nextStatus = contactReady \? "Scored" : "Needs Data"/);
assert.match(scorePipeline, /hasVerifiedOperationalNeedForAutomaticOutreach/);
assert.match(scorePipeline, /const SENDABLE_STATUSES = \["Ready for Outreach", "Follow-Up Scheduled"\]/,
  "only the database-enforced owner-authorized policy may move a prospect into a sendable state");
console.log("PASS sourced opportunity qualification, unattended authorization policy, and safety controls");
