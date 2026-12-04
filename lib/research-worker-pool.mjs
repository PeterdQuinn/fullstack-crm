export const DEFAULT_RESEARCH_CONCURRENCY = 2;
export const MAX_RESEARCH_CONCURRENCY = 5;

export function researchPoolSize(configured) {
  const value = Number(configured);
  return Number.isFinite(value) && value > 0
    ? Math.max(1, Math.min(MAX_RESEARCH_CONCURRENCY, Math.floor(value)))
    : DEFAULT_RESEARCH_CONCURRENCY;
}

export function researchClaimSize(requestedBatchSize, concurrency) {
  const requested = Number(requestedBatchSize);
  const pool = Number(concurrency);
  return Math.max(1, Math.min(25, Math.floor(Number.isFinite(requested) && requested > 0 ? requested : 1),
    Math.floor(Number.isFinite(pool) && pool > 0 ? pool : 1)));
}

export async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(items.length, Math.max(1, Math.floor(concurrency)));

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index], index);
    }
  }));

  return results;
}
