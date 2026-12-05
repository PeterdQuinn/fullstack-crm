import assert from "node:assert/strict";
import { mapWithConcurrency, researchClaimSize, researchPoolSize } from "../lib/research-worker-pool.mjs";
import { classifyResearchQuality } from "../lib/research-quality.mjs";

assert.equal(researchPoolSize(undefined), 2, "default worker concurrency stays conservative");
assert.equal(researchPoolSize("3"), 3, "configured concurrency is honored");
assert.equal(researchPoolSize("100"), 5, "provider concurrency has a hard ceiling");
assert.equal(researchPoolSize("invalid"), 2, "invalid configuration falls back safely");
assert.equal(researchClaimSize(25, 2), 2, "claim count cannot exceed workers that will start");
assert.equal(researchClaimSize(25, 5), 5, "a larger approved pool remains bounded");
assert.equal(researchClaimSize(0, 0), 1, "claims always have a valid minimum");
const sourcedObservation = { identityScore: 70, sourceUrl: "https://example.com/careers" };
const corroboratedObservation = { ...sourcedObservation, evidenceType: "verified" };
assert.equal(classifyResearchQuality({ provider: "deterministic", observations: [] }), "no_evidence");
assert.equal(classifyResearchQuality({ provider: "company_website", observations: [sourcedObservation] }), "partial");
assert.equal(classifyResearchQuality({ provider: "firecrawl", observations: [sourcedObservation], warning: "some sources unavailable" }), "partial");
assert.equal(classifyResearchQuality({ provider: "firecrawl", observations: [sourcedObservation] }), "partial");
assert.equal(classifyResearchQuality({ provider: "ollama", observations: [corroboratedObservation] }), "complete");

let inFlight = 0;
let maxInFlight = 0;
const completed = [];
const results = await mapWithConcurrency(Array.from({ length: 11 }, (_, index) => index), 3, async (item) => {
  inFlight++;
  maxInFlight = Math.max(maxInFlight, inFlight);
  await new Promise((resolve) => setTimeout(resolve, item % 2 ? 3 : 1));
  completed.push(item);
  inFlight--;
  return item * 2;
});
assert.equal(maxInFlight, 3, "worker pool never exceeds configured concurrency");
assert.deepEqual(results, Array.from({ length: 11 }, (_, index) => index * 2), "all claimed candidates complete once in source order");
assert.equal(new Set(completed).size, 11, "no candidate is processed twice");
console.log("PASS bounded research worker pool, batch claims, and candidate completion");
