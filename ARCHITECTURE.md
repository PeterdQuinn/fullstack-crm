# Full Stack HQ — Architecture

A single-operator cold-outreach CRM that runs itself. It discovers local
businesses, finds their contact details, researches them, scores them, writes
and sends a three-touch email sequence, reads the replies, and books the
meeting. A human is required for the sales conversation and nothing else.

**Two isolated workspaces run in it.** The HVAC-and-trades pipeline is live in
the FSS database. The Learning Lantern Academy insurance workspace targets
producer recruiting and buyer research across five states in the separate
ProducerForge database. Credentials, tables, outbox, switches, and budgets are
kept separate; the applications share code patterns only.

Insurance schema recovery is documented in [supabase/INSURANCE_MIGRATIONS.md](supabase/INSURANCE_MIGRATIONS.md).
Migration 028 adds the standalone outbox's `send_limit`; migration 029 reconciles
missing insurance tables and RPCs without clearing data or changing saved settings.

HQ workspace context and records are added by migration 031 (FSS database).
See [the incremental workspace plan](docs/HQ_WORKSPACE_REFACTOR.md) for the
two-workspace hierarchy, nested HVAC, permissions and separate insurance context
migration. Existing CRM and insurance routes remain operational modules.

Migration 032 prioritizes the legacy outreach queue, records each lead's latest
outreach hold reason, corrects incomplete "Ready for Outreach" statuses, and
requires a verified contact source before score promotion or email delivery.

| | |
|---|---|
| **Stack** | Next.js 14 (App Router) · TypeScript · Supabase/Postgres · Tailwind |
| **Size** | ~19,000 lines across `app/` and `lib/` · 61 API routes · 14 CRM pages · 50 libs · 32 migrations |
| **Deploy** | Vercel, auto-deploy from `main` → `fullstack-crm-nine.vercel.app` |
| **Scheduler** | GitHub Actions (`.github/workflows/cron.yml`) — `vercel.json` declares no crons |
| **Auth** | Signed session cookie from `/login` (`lib/session.ts`), verified in middleware; HTTP Basic as a second door; `CRON_SECRET` on every `/api/cron/*` verb and on `/api/scrape-phone`; provider signatures on webhooks. See **Security**. |
| **Targeting** | Owner-editable niches × US cities, stored in `automation_settings`, rotated one pairing per run by `next_discovery_target()` |
| **Outreach markets** | `lib/outreach-markets.ts` defaults to `*` (any named niche) and still fails closed on a lead with no market. Narrow it with `OUTREACH_MARKETS`. |
| **Master switch** | `automation_settings.enabled` for HVAC, toggled at `/crm/automation`. Insurance has three of its own — `enabled`, `sending_enabled`, `autopilot` — at `/insurance`. |
| **Score bar** | 20, defined once in `lib/score-thresholds.ts` and mirrored by `save_automation_score`. An exact 50 is excluded everywhere: it is what gets written when every AI provider is down. |

---

## The Pipeline

```
DISCOVER → ENRICH → RESEARCH → SCORE → SEND → FOLLOW UP → REPLIES → BOOK
```

Each stage is an HTTP endpoint under `/api/cron/`, fired by GitHub Actions and
wrapped in `withAutomationRun()`, which checks the cron secret, honours the
pause flag, and writes a row to `automation_runs` recording the stage, status,
result and duration. A stage that returns errors is recorded as failed rather
than reported green.

### 1. Discover — `cron/discover-leads`, daily
Two sources, deduplicated against existing leads before anything is written.

- **Google Places (New)** — `places:searchText`. A weekly cap is reserved in the
  database *before* any HTTP call, so cost cannot run away.
- **OpenStreetMap Overpass** — free second source. Mirrors are queried in
  parallel (`Promise.any`), so one busy server cannot zero out a run.

The niche and city come from `next_discovery_target()`, which advances a cursor
through the owner's saved lists. Manual mode (`/crm/discovery`) takes a niche,
city, state, ZIP, radius, and quality filters. Results are AI-cleaned and
structured before import. Deduplication now runs *before* the result limit, so a
run that mostly rediscovers known businesses still returns a full batch of new
ones.

`lib/discovery-pipeline.ts` · `lib/discovery-sources.ts` · `lib/discovery-clean.ts` · `lib/targeting.ts`

### 1a. Deterministic screen — `cron/screen-prospects`, daily at 06:30 Phoenix
The existing CRM records are triaged in bounded batches of up to 1,000 using
business identity, email syntax, suppression state, duplicate-mailbox detection,
industry and location. Arizona target industries are considered first. The
screening result is stored as a persistent per-lead checkpoint and surfaced in
`automation_runs` and the daily owner digest. Unchanged records are not rescanned.

This is a research queue, **not** a sales qualification or send authorization.
It never changes a lead's status, creates AI scores, sends an email or publishes
content. Contact-source evidence, a specific business need, a relevant service
fit and the existing approval gates remain required before outreach.

Automated scoring leaves a contactable prospect in *Scored*. The owner-authorized
unattended policy may move a narrow set of Full Stack's own Arizona prospects to
*Ready for Outreach*: verified contact provenance, a real non-fallback score,
service fit, and a recent HTTPS observation with at least two corroborating
sources and a strong business identity match. A public observation is a
conversation opportunity, not proof of private operational pain. Every first
touch is checked against this policy again at the outbox boundary. Suppression,
mailbox deduplication, rate limits, approval controls on campaigns, and the
company mailing-address delivery gate remain active.

`supabase/migrations/033_bounded_prospect_screening.sql` ·
`supabase/migrations/034_owner_approval_before_outreach.sql` ·
`supabase/migrations/035_owner_authorized_automatic_outreach.sql` ·
`supabase/migrations/036_accounts_suppression_outreach_cap.sql` ·
`app/api/cron/screen-prospects/` · `lib/automation-schedule.ts`

### 2. Enrich — `cron/enrich-leads`, 3×/day

This stage gathers company identity, public observations and contact details.
The production 25-record run on 2026-12-06 completed with 20 records lacking
identity-matched evidence and five with single-source evidence; no record met
the corroboration threshold. The worker completed successfully, but that run
produced zero qualified sales opportunities.

A static crawl of the business's own site, walking internal links and merging
what each page yields: email, phone, owner name, address, description, booking
or dispatch software, website technologies, social profiles, Google Business
profile. HVAC-specific signals (`lib/hvac-signals.ts`) still exist for the
trades — booking, after-hours capture, financing, maintenance plans, brands,
certifications, licence numbers.

Twenty leads per run against a 75-second budget, so the route cannot outrun its
120-second ceiling — the static scrape now averages about two seconds. Supply, not the send cap, is the binding constraint on this
system: enrichment is what converts a discovered business into a mailable one.

Addresses are read from the **markup**, not `$("body").text()`: Cloudflare's
XOR-obfuscated mailto, JSON-LD, meta tags and `info [at] example [dot] com` all
carry an address no text scan can see. What is found is then *ranked* — the
site's own domain wins, and an address on a third-party company domain is
rejected, because the first live run of the new extractor returned the web
designer's footer credit. A blocked page is retried once as a full browser
navigation, and a transport failure falls back to the www/apex twin.

`app/api/scrape-phone/route.ts` · `lib/email-extract.ts` · `lib/enrich.ts` · `lib/hvac-signals.ts`

### 3. Research — `cron/research-leads`, 3×/day
Its own scheduled stage, not a passenger on enrichment: one lead's research is
four Firecrawl searches, up to five page scrapes and an LLM read, and can take
70 seconds on its own.

Grouped searches cover BBB/licensing/reputation, hiring, geographic expansion,
advertising and technology adoption. Results must pass an identity gate on
domain, name, phone, address, owner and geography before a page is opened.
Accepted pages are reduced to dated observations in
`lead_internet_observations`, and a footprint and momentum score are written to
`lead_internet_intelligence`.

**Two separate outputs, and only one may reach a prospect.**

- *Keyword observations* are sentences matched by pattern. They are useful to a
  human reading the call queue or research page and are **never** used in
  outreach copy — on live data they surfaced BBB disclaimers, directory listing
  titles and the company's own marketing slogans.
- *An outreach fact* is produced by an LLM reading the same pages and returning
  one specific, checkable, third-person sentence about that business, or
  nothing. Nothing is the correct answer more often than not. This is the only
  observation permitted into an email.

`verified` now requires two independent sources; a single confident scrape is
`single_source`.

`lib/lead-research.ts` · `lib/internet-intelligence.ts` · `lib/fact-extraction.ts` · `lib/research-evidence.ts`

### 4. Score — `cron/process-discovered-leads`, 3×/day
The AI produces a score, a relevant service angle, a first message, a follow-up,
and what still needs confirming. It must leave private pain unestablished unless
business-confirmed evidence exists. Research observations are passed into the
scoring prompt as sourced context. Score and its status change commit together
through `save_automation_score()`.

The bar is **20**, defined once in `lib/score-thresholds.ts`. Scoring stages a
lead as *Scored*. Migration 035 adds the separate `authorize_automated_outreach`
database policy; only matching evidence for the founding Full Stack tenant can
set *Ready for Outreach*. An exact 50 is excluded everywhere: it is the literal
value written when every provider fails, and a lead holding one is re-scored by
`cron/process-discovered-leads` rather than mailed. The worker processes three
bounded candidates per invocation and persists each result before continuing.

Scoring **fails loudly**: if every provider is down, the lead is left for the
next run rather than promoted to an owner-review or sendable state on a fallback 50.

`lib/ai-scoring.ts` · `app/api/cron/process-discovered-leads/`

### 5. Send — `cron/automation`, 3×/day
Sends first-touch emails to leads scoring at least 20 in an approved market,
preferring leads that have a verified outreach fact so the scarce daily budget
goes to the personalised opener.

**Every email goes through a transactional outbox.** The message is saved before
it is sent, reserved by `claim_email_outbox()`, and committed by
`finalize_email_outbox()`. The log row, lead progress, audit entry and next
follow-up task commit in one database transaction or not at all — a crash
between the provider accepting a message and the bookkeeping landing can no
longer leave a lead mailed but untracked.

- Reservation is serialised by an advisory lock, so the daily cap holds across
  concurrent senders.
- A send left unconfirmed past 23 hours moves to `needs_review` rather than
  being replayed after the provider has forgotten the idempotency key.
- `cron/automation` runs `recoverEmailOutbox()` first, repairing anything an
  interrupted run left behind.

`lib/email-outbox.ts` · `lib/resend.ts` · `lib/email-templates.ts` · `lib/email-sequence.ts` · `lib/email-validation.ts`

### 6. Follow up — `cron/process-followups`, hourly
Touches 2 and 3, three days apart, sent when due. This is the path that knows
how to stop on a reply, which is why `lib/automation.ts` deliberately keeps a
narrower `SENDABLE_STATUSES` for touch 1.

### 7. Replies — `cron/poll-replies`, hourly
The owner's Outlook mailbox is polled through Microsoft Graph. Matching a reply
to a lead has three tiers, each required to be unambiguous:

1. **Address** — exact match on `leads.email`.
2. **Thread** — the reply quotes a subject we actually sent (`Re:`/`Fwd:`
   stripped). Accepted only when exactly one lead was sent that subject.
3. **Company domain** — accepted only when the domain is not a shared mail
   provider and exactly one lead uses it. 24 public providers are excluded:
   matching `gmail.com` alone once paired a reply from one person to an
   unrelated lead on the same free provider.

This matters because 57% of the mailable list is a role inbox, so the likeliest
real reply arrives from an address we never wrote to. Every match records *how*
it matched.

Each reply is classified into eight categories and acted on:

- **Interested** → Calendly link sent, status *Booking Link Sent*
- **Not interested** → Do Not Contact
- **Unclear** → follow-up task for a human

`lib/graph-inbox.ts` · `lib/reply-actions.ts` · `lib/reply-policy.ts`

### 8. Book and close
The CRM emails the Calendly link from `lib/reply-actions.ts`, then tracks the call queue, logged outcomes, bookings, and the onboarding hand-off. As of the Dec 7, 2026 session, the booking-tool decision (Calendly vs GoHighLevel) and calendar hours are still open. See [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md).

---

## Delivery feedback

The Resend webhook handles `delivered`, `bounced`, `complained`, `failed`,
`opened` and `clicked`.

**Open and click tracking are enabled** (`open_tracking` / `click_tracking` on
the Resend domain, turned on 2026-09-09 and verified end to end by reading a
sent message back out of the mailbox and confirming the pixel and rewritten
links). Historical sends predate it and will always read 0% opened.

Cold outreach and transactional mail are separate reputations
(`lib/mail-policy.ts`). Transactional mail stays on `RESEND_FROM_EMAIL`. Cold
outreach uses `OUTREACH_FROM_EMAIL` and `OUTREACH_DOMAIN` when those are set,
and otherwise keeps the existing sender so a deploy does not mail from an
unverified domain. PR #30 (cold-email deliverability fix) is merged. 353
earlier cold emails got zero replies, most likely because SPF was failing on
the shared sending domain (`fullstackservicesllc.net`). Separate cold-email
domain DNS is still open.

A 2026-09-09 reading of those sends recorded 353 sent, 334 delivered (94.6%),
9 bounced (2.5%), 0 complaints, and 0 replies. This section then said SPF was
passing on that domain (DKIM on the root, MAIL FROM on `send.`) and that
authentication had never been the problem. That conclusion is withdrawn.

---

## Suppression is per channel, not per lead

A bounce says an address is dead. It does not say the business asked to be left
alone, and it does not disconnect their phone.

| Kind | Meaning | What still works |
|---|---|---|
| `permanent` | `opt_out`, `complained`, *Do Not Contact* — a person asked to stop | Nothing. No channel, ever. |
| `address` | Hard bounce, or an address rejected before sending | Phone, and finding a better address |
| `transient` | Full mailbox, throttle, temporary failure | Retry the same address |

Every bounce records Resend's bounce type and the receiving server's
diagnostic; the pre-send mailability check records its own reason and transient
flag. `/crm/suppressed` shows the reason and offers the three things worth
doing — retry, find a new address, or move to the call queue — and refuses to
act at all on a lead whose owner asked to stop.

`lib/suppression.ts` · `app/api/crm/suppressed/action/`

---

## AI Layer

`lib/ai-providers.ts` is a shared registry of task-specific chains, each ordered
by an env var and failing over provider by provider. Only providers holding a
key are called; reordering needs no code change.

| Task | Env var | Used by |
|---|---|---|
| Reply classification | `CLASSIFIER_PROVIDERS` | `classifyReply` |
| Lead scoring | `SCORING_PROVIDERS` | `scoreLead` |
| Email drafting / summaries | `DRAFT_PROVIDERS` | `generateLeadSummary` |
| Discovery cleanup | `CLEANUP_PROVIDERS` | `cleanAndStructureLeads` |
| Outreach fact extraction | `EXTRACTION_PROVIDERS` | `extractOutreachFact` |

Providers: Ollama, Groq, Gemini, Kimi, Anthropic, Kablewy. Free and cheap tiers
head every chain. `scripts/ai-health-check.mjs` probes every provider × chain
pair with real calls.

Gemini and Ollama carry the work in practice. Kimi and Anthropic are
quota/credit blocked; `api.kablewy.com` does not resolve, so it fails on DNS in
about zero milliseconds and costs nothing sitting in the chain.

---

## External services

| Service | Used for | Guard |
|---|---|---|
| **Google Places (New)** | Discovery | Weekly cap reserved in the DB before any call (`GOOGLE_PLACES_WEEKLY_CAP`, default 100 ≈ $3/week) |
| **OpenStreetMap** Overpass + Nominatim | Free second discovery source, geocoding | Parallel mirrors, first usable answer wins |
| **Firecrawl** | Internet research: search + page scrape | Per-lead 70s hard cap; 2 leads per run |
| **Resend** | Sending, delivery webhooks, open/click tracking | Transactional outbox, idempotency keys, daily cap |
| **Microsoft Graph** | Reading the owner's Outlook inbox | Fails loudly (503) when unconfigured |
| **Calendly** | Booking | Single link, no OAuth |
| **Supabase / Postgres** | All state | RLS on, service role from the server only |
| **Vercel** | Hosting | Auto-deploy from `main` |
| **GitHub Actions** | Scheduling | `CRON_SECRET` on every call |

---

## Data Model

Supabase/Postgres, service-role access from the server only (RLS on, no anon
policies).

| Table | Holds |
|---|---|
| `leads` | The business record, its status, and its suppression reason/kind |
| `lead_ai_summaries` | Pain point, angle, messages, score, confidence |
| `lead_research_facts` | Per-field evidence with certainty and source URL |
| `lead_internet_observations` | Dated internet signals, including the one LLM-extracted outreach fact |
| `lead_internet_intelligence` | Footprint and momentum scores per lead |
| `lead_socials` | Discovered social/Google profiles |
| `email_outbox` | Every outbound message, its reservation state and provider id |
| `automation_settings` | The pause flag, saved niches and cities, discovery cursor |
| `automation_runs` | Every scheduled run: stage, status, result, duration |
| `status_audit_log` | Append-only trail of who changed what and why |
| `follow_up_tasks` | Scheduled touches and human tasks |
| `outreach_log` | What was sent and what happened to it (delivered/opened/clicked/bounced/replied) |
| `appointments` / `call_logs` / `lead_notes` | Close-stage records |
| `cron_failures` | Legacy automation error trail |
| `lead_discovery_config` | Google weekly quota counter |
| `insurance_prospects` | The insurance record: contact, licence evidence, stage, score, sequence state, `duplicate_of` |
| `insurance_activities` | Append-only timeline: discovered, enriched, scored, stage, note, email, reply, suppression |
| `insurance_tasks` | Due insurance work — queued touches and a human's read-the-reply |
| `insurance_settings` | The three insurance switches, tracks, states, queries, cursor, caps |
| `insurance_search_cache` / `insurance_api_usage` | One-hour search cache and the atomic monthly request counter |
| `insurance_email_outbox` | Insurance-only outbound queue and delivery state |

The HVAC `email_outbox` belongs to the FSS database. Insurance uses
`insurance_email_outbox` in the ProducerForge database; no insurance row is
written to the FSS outbox.

Database functions carry the transactional work: `claim_email_outbox`,
`finalize_email_outbox`, `save_automation_score`, `next_discovery_target`,
`save_insurance_score`, `next_insurance_target`, `reserve_insurance_request`.

29 lead statuses drive the UI, coloured from one source of truth
(`tailwind status.*` → `lib/status-colors.ts`). Queue membership lives in
`lib/queue-definitions.ts` so a dashboard badge and the page it links to cannot
disagree.

---

## Automation schedule

Eleven cron endpoints, each guarded by `CRON_SECRET` on every verb — middleware
deliberately exempts `/api/cron`, so an unguarded verb would be world-callable.

Phoenix is UTC-7 year round. `lib/automation-schedule.ts` mirrors the workflow
so the UI can say when a stage next runs; a contract test asserts the two agree.

| UTC | Phoenix | Stage |
|---|---|---|
| 13:00 | 06:00 | `discover-leads` |
| 13:30 | 06:30 | `screen-prospects` (≤1,000 changed rows, database-only) |
| 14:00, 17:00, 20:00 | 07:00, 10:00, 13:00 | `enrich-leads` |
| 14:45, 17:45, 20:45 | 07:45, 10:45, 13:45 | `research-leads` |
| 15:00, 18:00, 21:00 | 08:00, 11:00, 14:00 | `process-discovered-leads` |
| 16:00, 19:00, 22:00 | 09:00, 12:00, 15:00 | `automation` (send) |
| 14:30–23:30 hourly | 07:30–16:30 | `poll-replies` |
| 14:35–23:35 hourly | 07:35–16:35 | `process-followups` |
| 01:00 | 18:00 | `daily-digest` |
| 14:15, 20:15 | 07:15, 13:15 | `insurance-pipeline` |

`cron/send-daily-emails` is legacy and not scheduled.

**The digest is the dead-man switch.** It reads `automation_runs`, names failed
and stalled stages in plain language, and raises `CRM ALERT` in the subject
line — including for the quietest failure of all: every stage green while
nothing was sent and mailable leads were waiting.

---

## Interface

Desktop sidebar, mobile bottom tab bar (`app/crm/_components/CrmNav.tsx`).

| Page | Purpose |
|---|---|
| `automation` | Running or paused, what ran, what failed, when each stage next fires, and the targeting lists |
| `unified-dashboard` | Today's numbers and what needs action |
| `replies` | Inbound replies and their classification |
| `call-queue` | Leads to phone, with outcome logging |
| `bookings` | Scheduled meetings |
| `discovery` | Manual + auto lead scraping |
| `dm-queue` | **Research Center** — facts, weaknesses, sources |
| `email-queue` | Outbound review and send |
| `onboarding` | Won-deal hand-off |
| `leads` | Full searchable table |
| `suppressed` | Why each lead is suppressed, and what can still be done |
| `reports` | Every stage, the send funnel with rates, and supply |
| `insurance` | The Learning Lantern Academy control room — dedicated pipeline, discover, tasks, and activity routes; three switches; stage board; agent/license/language filters; bulk stage actions; fit evidence; outreach preview; and record history |

Theme: NY Jets palette — Gotham Green `#125740` primary (`brand`), Kelly Green
accent, Stealth Black, Streak White. Status colours stay distinct from the brand
so warnings stay readable. Contrast is WCAG AA throughout.

**Read routes must never be served stale.** `force-dynamic` alone does not stop
Next caching supabase-js's own fetch; every read route also sets
`fetchCache = "force-no-store"` and wraps the client's fetch with
`cache: "no-store"`. Without it the automation page reported the system paused
while it was sending.

---

## Security

Reviewed 2026-09-13. Five findings, all fixed and verified against production.

| Was | Now |
|---|---|
| `/api/scrape-phone` answered **200 to anyone on the internet** — it fetches a caller-supplied URL, follows redirects, and on the slow path launches a headless browser | Requires the cron secret or a signed session, and refuses any non-public URL (localhost, private ranges, embedded credentials, non-http schemes) |
| `/api/appointments` was public; inert only because Google Calendar is unconfigured | Behind the middleware matcher |
| An inbound sender's address went straight into `ilike`, where `%` and `_` are wildcards — a sender could match unrelated leads, and autopilot would then act on the match | Patterns escaped before every `ilike` |
| Nothing between an attacker and unlimited guesses at one password | Per-IP brake on `/api/auth/login`, 8 attempts per 15 minutes |
| The session signing key derived half its entropy from `CRON_SECRET`, which lives in GitHub Actions | `SESSION_SECRET` when set; the derived key remains a fallback |

Eight packages nothing imported were removed, taking dependency advisories from
22 to 2. Both survivors need Next 16, a major upgrade; the critical one is a
self-hosted Image Optimizer DoS that does not apply on Vercel.

**The route matcher is the perimeter.** `/api/cron` and `/api/webhooks` are
exempt on purpose — they carry their own secret and signature checks — and
anything else added outside `/crm`, `/api/admin`, `/api/crm`, `/api/email`,
`/api/ai`, `/api/appointments` is public until it is listed. Both holes found in
the review were routes that had quietly landed outside it.

---

## Cost controls

- Google Places weekly cap, reserved in the DB before any HTTP call, refunded
  when a request is rejected for credentials
- OpenStreetMap as a free second discovery source
- Firecrawl bounded to 2 leads per run with a 70s per-lead cap (~8 credits/lead)
- Free/cheap AI tiers at the head of every provider chain
- `DAILY_SEND_CAP` (default 40) overridable by env, so a cold sending domain can
  be warmed slowly
- Insurance search capped at 100 requests per provider per month, reserved
  atomically before the call, with a one-hour result cache
- Domains that can never yield a lead are refused before import, so a wasted
  search is not also a wasted row
- Per-request timeouts and retry/backoff on every external call

---

## Testing

`npm test` runs seven suites — reply policy, the automation contract, AI
normalisation, the cron workflow, database retry, insurance, and email
extraction. The contract test is the important one: it reads the source and
asserts the properties that have broken before, so a regression fails the build
rather than the pipeline. **207 checks in the automation contract alone.**

`scripts/outbox-database-test.sql` exercises the outbox transaction against a
real database inside its own `BEGIN … ROLLBACK`: reservation, replay, saved
log/status/audit/followup, suppression survival, and the expired-retry cutoff.
It carries its own transaction rather than trusting the caller — run bare it
once left a lead, two outbox rows and an audit entry in production.

**Tests cover the wiring, not only the rules.** Three failures in the insurance
deduplication all reported success: a PostgREST `.or()` built from a formatted
phone number matched nothing and raised nothing, and the duplicate check was
gated on what a scrape had just returned rather than on what the record held.
Both printed `0 merged`, which is indistinguishable from "nothing to merge". The
rules had unit tests the whole time and were never wrong; the wiring had none.
There are now contract checks for both shapes.

---

## Key files

| Path | Role |
|---|---|
| `middleware.ts` | Session/Basic auth over the CRM and private APIs; exempts `/api/cron` |
| `lib/ai-providers.ts` | Shared LLM layer, chains, retries |
| `lib/automation.ts` | Send phase and pipeline state machine |
| `lib/automation-runs.ts` | Cron auth, pause gate, run recording |
| `lib/automation-schedule.ts` | The schedule the UI reads |
| `lib/email-outbox.ts` | Transactional send path |
| `lib/mail-policy.ts` | Cold vs transactional sender, outreach domain, cold-send pacing |
| `lib/lead-research.ts` | Scheduled internet research |
| `lib/fact-extraction.ts` | The one observation allowed into an email |
| `lib/suppression.ts` | Per-channel suppression semantics |
| `lib/queue-definitions.ts` | What is in each queue, defined once |
| `lib/targeting.ts` | Niche and location defaults, niche validation |
| `lib/status-colors.ts` | Single source of truth for status colours |
| `lib/lead-stats.ts` | Single source of truth for KPIs |
| `lib/audit.ts` | Append-only change trail |
| `lib/score-thresholds.ts` | The score bar, defined once for six gates |
| `lib/email-extract.ts` | Finding an address in markup, and ranking what is found |
| `lib/insurance/pipeline.ts` | The insurance stages: discover, enrich, qualify, send |
| `lib/insurance/outreach.ts` | Insurance copy, the ten send refusals, the outbox hand-off |
| `lib/insurance/sources.ts` | What may be imported, and how a record can be worked |
| `lib/insurance/dedupe.ts` | When two records are one person — and when they are not |
| `supabase/migrations/` | Schema history (036 current on this branch) |

## Insurance pipeline (`insurance-pipeline`, 07:15 and 13:15 Phoenix)

A second autonomous pipeline beside the HVAC one, with its own switch, tables,
database, outbox, copy, and sending budget.

```
DISCOVER → ENRICH → QUALIFY → SEND → REPLIES
```

- **Discover** rotates one track x state per run through `next_insurance_target()`
  and saves what the search returns as *Research* records, deduplicated on the
  source URL — the same key the manual "Save for review" button uses, so a
  scheduled run and a human can never create two records for one page.
- **Enrich** reads the source page with `lib/email-extract`, and an agency's
  `/contact` and `/about` as well as the page a search engine happened to rank.
  It looks for a **phone as well as an address**: the best recruiting records
  come off profile networks that will never publish an address, and a producer
  with a phone is a lead that can be worked today. Measured on eight live
  Michigan agency pages: 5 emails, 7 phones.

Once enrichment has found contact details, `lib/insurance/dedupe.ts` decides
whether two source pages describe one person. An email match is decisive. A
phone match counts only alongside a name match, because five producers at one
agency publish one office number and merging on that alone would quietly delete
four real people. A duplicate is linked, never deleted, and can never be mailed.

**What gets imported at all** is decided by `lib/insurance/sources.ts`. The first
live run imported ten LinkedIn profiles and ten quote farms and produced zero
contactable leads, so quote farms, comparison sites, job boards and general
reference are refused before import. Carriers are refused for *buyers*, where
they are competitors, and kept for *recruiting*, where a captive agent's page is
one of the best targets there is. The workspace labels every record by how it can
be worked — email, call, or not reachable yet — instead of implying that anything
without an address is worthless.
- **Qualify** scores how clearly the SOURCE identifies one person worth writing
  to. It is never a judgment about a person's licence, income or intent, and it
  fails loudly rather than writing a placeholder.
- **Send** mails up to three touches, `sequence_gap_days` apart, through the
  insurance-only `insurance_email_outbox`. Insurance delivery state and daily
  limits never touch the FSS `email_outbox`.
- **Replies** are matched by exact address only — a lead is a business and can be
  matched by thread or domain; a prospect is a person, and guessing which person
  replied cannot be walked back. The only automated action is suppression.

Three separate switches, all off by default: `enabled` (discovery, enrichment,
scoring), `sending_enabled` (mail actually leaves), `autopilot` (a classified
"not interested" suppresses without a human). Every stage change, score, send,
reply and note is appended to `insurance_activities`, which is what the
workspace timeline reads.

**What it produced on first contact with live data.** The original queries
returned ten LinkedIn profiles and ten SEO pages — 21 records, zero of them
contactable. After the source policy and the phone-aware enrichment: 50 active
records, 20 reachable, 16 qualified, named producers in four states scored
80–95. The measured yield on eight Michigan agency pages was 5 emails and 7
phones. Most reachable records are **phone-only**, which is the honest channel
for recruiting; sending is for the minority that publish an address.

**Buyer-intent search does not find buyers.** Every buyers run returned quote
farms, listicles and competitors' landing pages — the qualifier scored them 5–30
and parked all of them, correctly, at Research. Anyone publicly asking about
insurance is buried under agencies optimised for that exact phrase. The track
remains available and the rotation is currently set to recruiting only.

`lib/insurance/pipeline.ts` · `lib/insurance/outreach.ts` · `lib/insurance/sources.ts` · `lib/insurance/dedupe.ts` · `app/api/cron/insurance-pipeline/`

## Insurance workspace

`/insurance` is the control room. Stable section routes are `/insurance/pipeline`,
`/insurance/discover`, `/insurance/tasks`, and `/insurance/activity`. The workspace
includes switches, run-now buttons, a stage board per track, agent-only and
multi-license filters, bilingual evidence filters, bulk stage actions, the due-task
queue, an activity feed, and a per-record panel with fit score, evidence, outreach
preview, notes, and history. Migrations 024–027 create the isolated insurance
schema and state-by-state license storage; HVAC automation does not query these
tables.

Search uses the imported `PRODUCERFORGE_OLLAMA_API_KEY` against the hosted web-search API, with `SERPAPI_API_KEY` as fallback. Results are source snippets for review, not verified license records or confirmed buyers. Repeated searches are cached for one hour. Requests have deadlines; each provider is capped at 100 requests per month. No localhost AI service or filesystem usage counter is required.

Drafts are instant templates with Peter's website and Calendly link. Optional editing uses the two imported `PRODUCERFORGE_GEMINI_API_KEY` credentials with bounded fallback to the template.

Sending is implemented and off by default. The copy states nothing about the
recipient that the data cannot support — no earnings figure, no lead promise, no
carrier claim, nothing about their licence, and no suggestion we know they are
shopping. A record discovered by the pipeline is named after its source page, so
a name is only used in a greeting when it actually looks like a person's name;
`scripts/insurance-test.cjs` asserts both, along with the ten reasons a send is
refused. Official licence feeds, carrier integrations, and migration of existing
ProducerForge records are surfaced as a read-only fallback when the insurance
prospect table is empty; explicit saves write to the insurance schema. Official
state license feeds and carrier integrations are not yet connected. Public
language evidence is ranked conservatively and is not a language test.

Verification: `npm run test:insurance`; live search, persistence, and draft checks use the authenticated `/api/crm/insurance/*` routes. Secrets remain server-side.


## Insurance company fit (migration 022)

Apply `supabase/migrations/022_insurance_company_fit.sql` before deploying this
version. It adds per-track `insurance_settings.targeting`, a JSON
`insurance_prospects.fit_assessment`, the atomic profile update and candidate
selection functions, and an insurance-only outbox trigger. No HVAC targeting
rules change.

The workspace now lets the owner define the company, actual offer, must-haves,
dealbreakers and discovery terms independently for recruiting and buyers.
An unconfigured track retains source-based qualification; it is explicitly
labelled as having no company targeting configured. Saving a profile activates
company-fit requirements for that track's sends, including queued retries.

Scheduled qualification evaluates saved discovery excerpts. The individual
**Research company fit** action spends at most one search operation (provider
fallback may reserve one request per provider), using the existing monthly
quota, and assesses the resulting excerpts together. Sources are search
excerpts, not fetched full pages or verified licensing data. A saved source's
original retrieval time is unknown and displayed as such. The model returns
criterion matches with exact quotations. The application rejects unknown URLs
and quotations absent from the supplied excerpts, then computes potential fit,
not fit, or needs research. This validates citation grounding, not semantic
truth: human source review and authoritative license checks remain necessary.
No public-source assessment is labelled high confidence, buying intent, or a
promise that a producer wants to move.

Required criteria include individual identity, evidence of the selected state,
and relevance to the offer; buyer relevance requires an explicit insurance
question. Missing required evidence holds outreach. Positive evidence of a
dealbreaker rejects fit; unknown dealbreakers remain visible. Fit expires after
30 days or a change to profile/name/state/track/source. Expiry measures assessment
age, not source publication freshness. The send helper and database trigger both
require a current potential-fit assessment when a target profile exists. The
legacy minimum score, suppression, sequence and sending controls still apply.

Run `npm run test:insurance` for profile validation, fabricated citations,
missing evidence, supported contradictions and exclusions, expired/changed
assessments, and outreach gating. Apply and test the SQL in a database before
production rollout; local unit tests do not execute database triggers.


## Bilingual-first producer recruiting (migration 023)

Apply `supabase/migrations/023_insurance_bilingual_priority.sql` after 022 and
before deploying the matching backend. `insurance_settings.recruiting_languages`
defaults to `{ "enabled": true, "preferred_languages": [] }`: prioritize any
explicitly stated bilingual/multilingual ability. `preferred_languages` can
specify a pair (for example English and Spanish); every requested language must
appear together in the same supported statement. Empty preferences do not imply
English/Spanish. This preference ranks candidates, not their qualification.

`lib/insurance/languages.ts` extracts explicit language declarations from named
public search profiles and fetched page text. It stores original excerpts,
source URLs, source kinds, attribution, languages and check timestamps in
`insurance_prospects.language_assessment`. No model calls or contact-provider
charges are added. Names, ethnicity, location, and page language never establish
language ability. Agency/team claims remain possible clues. Unsupported claims,
negations and job requirements do not become confirmed individual abilities.
This conservative rule parser can miss valid claims and is not language testing.

The priority groups are: 0 supported bilingual match; 1 possible language clue
requiring confirmation; 2 remaining/unknown language prospects. Assessments
expire after 30 days, or when the record name changes. Preferred-language changes
are evaluated against existing evidence immediately. The SQL priority function
is used before LIMIT in enrichment, qualification, initial outreach and workspace
selection. Suppression, score, company fit and daily caps continue to apply;
due follow-ups retain their existing precedence. Buyer records are not assessed
for language and receive the ordinary priority value. Existing recruiting rows
are included for language enrichment even if their contact details are complete.
A six-hour recruiting enrichment cooldown prevents unreachable records occupying
every batch. Less-informative refreshes preserve stronger evidence only until
its original expiry; they never renew that evidence's timestamp.

Discovery uses two language-focused passes followed by one general pass per
track/state rotation cycle. It makes one search operation per run, preserving the
existing provider fallback and monthly quotas. General prospects are retained.
This is public-profile search and enrichment, not a new state licensing-list
connector or an imported national producer database.

Authenticated backend API:
- `POST /api/crm/insurance/action` with
  `{ "action": "language-targeting", "settings": { "enabled": true, "preferred_languages": ["English", "Spanish"] } }`
- `GET /api/crm/insurance/recruiting-queue?group=bilingual&limit=50&offset=0`
  (`group`: `all`, `bilingual`, `possible`, `other`). Returns sorted prospects,
  per-group counts across the whole active recruiting queue, the filtered total,
  pagination, settings, and supported language names. Counts reflect the current
  preferences. With priority disabled, all records fall in `other`.
- Existing workspace/prospect reads now return records in backend priority order
  and expose stored language evidence. No UI language controls are added here.

`npm run test:insurance-languages` tests attribution, preferred pairs, stale
assessments, broad-search rotation, discovery writes, and webpage enrichment with
network/database fakes. `scripts/insurance-language-database-test.sql` exercises
priority, filtering, counts and pagination in a rollback transaction after the
migrations are applied.
