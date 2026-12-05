import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { classifyPublicSource, legionResearchQuery, normalizeMarketSearchRows } from "../lib/legion-market-research-core.mjs";

const dates = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"];
const markets = dates.map(day => legionResearchQuery(day).market);
assert.equal(new Set(markets).size, 5, "the market rotation must cover each selected Full Stack vertical");
assert.match(legionResearchQuery("2026-12-04").query, /Arizona .* 2026 .* competitors/);
assert.throws(() => legionResearchQuery("not-a-day"), /Arizona calendar day/);

const rows = normalizeMarketSearchRows([
  { title: "BLS outlook", link: "https://www.bls.gov/example?utm_source=private", snippet: "Hiring trend", date: "2026-11-01" },
  { title: "Duplicate", link: "https://www.bls.gov/example", snippet: "Duplicate" },
  { title: "Unsafe", link: "http://127.0.0.1/private", snippet: "Do not keep" },
  { title: "Credentials", link: "https://user:pass@example.com/private", snippet: "Do not keep" },
  { title: "Other", link: "https://example.com/report#secret", snippet: "Public snippet", date: "unparseable date" },
], "2026-12-05T12:00:00.000Z");
assert.equal(rows.length, 2);
assert.equal(rows[0].url, "https://www.bls.gov/example");
assert.equal(rows[0].searchPublishedAt, "2026-11-01T00:00:00.000Z");
assert.equal(rows[1].searchPublishedAt, null);
assert.equal(rows[1].searchDateLabel, "unparseable date");
assert.equal(classifyPublicSource(rows[0].url), "official_government");
assert.equal(classifyPublicSource(rows[1].url), "other_public_source");
assert.equal(JSON.stringify(rows).includes("user:pass"), false);

const route = await readFile(new URL("../app/api/crm/legion-market-research/route.ts", import.meta.url), "utf8");
const middleware = await readFile(new URL("../middleware.ts", import.meta.url), "utf8");
const service = await readFile(new URL("../lib/legion-market-research.ts", import.meta.url), "utf8");
assert.match(route, /runLegionMarketResearch\(cycleId\)/);
assert.match(middleware, /"\/api\/crm\/:path\*"/);
assert.match(service, /insurance_search_cache/);
assert.match(service, /reserveInsuranceRequest\(provider\)/);
assert.match(service, /slice\(0, 3\)/, "at most three result pages can be fetched");
assert.match(service, /sourcePageRetrieved: Boolean\(excerpt\)/);
const websiteResearch = await readFile(new URL("../lib/internet-intelligence.ts", import.meta.url), "utf8");
assert.match(service, /pinnedPublicLookup\(selected\.address, 4\)/);
assert.match(websiteResearch, /pinnedPublicLookup\(selected\.address, 4\)/);
console.log("Legion fresh market research: bounded daily query rotation, safe source normalization, cached idempotency, provider budget and authenticated route passed.");
