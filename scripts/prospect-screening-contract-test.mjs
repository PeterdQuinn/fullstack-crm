import assert from "node:assert/strict";
import fs from "node:fs";

const migration = fs.readFileSync("supabase/migrations/033_bounded_prospect_screening.sql", "utf8");
const route = fs.readFileSync("app/api/cron/screen-prospects/route.ts", "utf8");
const workflow = fs.readFileSync(".github/workflows/cron.yml", "utf8");
const digest = fs.readFileSync("app/api/cron/daily-digest/route.ts", "utf8");

assert.match(migration, /pg_advisory_xact_lock\(hashtext\('crm-prospect-screening-batch'\)\)/, "overlapping runs must serialize");
assert.match(migration, /least\(coalesce\(p_limit, 1000\), 1000\)/, "database RPC must cap work at 1,000 rows");
assert.match(migration, /q\.lead_id is null or q\.source_updated_at is distinct from coalesce\(l\.updated_at, l\.created_at, '-infinity'::timestamptz\)/, "persisted checkpoints must avoid unchanged rescans");
assert.match(migration, /arizona_target_research/, "Arizona target businesses must be classified separately");
assert.match(migration, /as arizona,[\s\S]*as target_market/, "geography and industry fit must be separate classifications");
assert.match(migration, /duplicate_mailbox/, "shared mailboxes must be held for review");
assert.match(migration, /other\.tenant_id = l\.tenant_id/, "mailbox deduplication must not cross tenant boundaries");
assert.match(migration, /coalesce\(c\.opt_out, false\).*coalesce\(c\.complained, false\)/s, "suppression flags must remain a hard exclusion");
assert.match(migration, /outreachAuthorized', false/, "screening must not authorize outreach");
assert.doesNotMatch(migration, /update\s+public\.leads\s+set\s+status/i, "screening must not promote leads into a sendable state");
assert.match(route, /PROSPECT_SCREEN_BATCH_SIZE/, "batch size must be configurable");
assert.match(route, /Math\.min\(Math\.floor\(configured\), 1000\)/, "route must enforce the same batch ceiling");
assert.match(route, /withAutomationRun\("screen-prospects"/, "execution must use the existing auth, pause and audit wrapper");
assert.match(workflow, /30 13 \* \* \*/, "screening must have a daily 06:30 Arizona cloud schedule");
assert.match(workflow, /routes=screen-prospects/, "scheduled trigger must dispatch the screening route");
assert.match(digest, /prospectsQueuedForResearch/, "daily executive digest must report screened and research-queue counts");
console.log("PASS bounded prospect-screening safety, checkpoint, auth and scheduler contracts");
