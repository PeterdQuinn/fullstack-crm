import { INSURANCE_STATES, safePublicUrl, type InsuranceSource, type InsuranceState, type InsuranceTrack } from "./types";

type SearchOptions = { track: InsuranceTrack; state: InsuranceState; query: string };
type Provider = "tavily" | "serpapi" | "ollama";
type MeteredProvider = Exclude<Provider, "tavily">;
export interface SearchResult { sources: InsuranceSource[]; provider: Provider; query: string; searchedAt: string; warning?: string }

// Keep transient provider faults out of the hot research loop. In particular,
// an invalid key must not consume the shared monthly request budget once per
// prospect during a single worker batch.
const providerCooldownUntil = new Map<Provider, number>();
export function insuranceQuery({ track, state, query }: SearchOptions): string {
  const territory = INSURANCE_STATES[state];
  // A query result is evidence to review, not a verified person or purchase intent.
  return track === "recruiting"
    ? `${query || 'life insurance agent producer NPN'} ${territory}`
    : `${query || '"looking for" "life insurance"'} ${territory}`;
}
export function normalizeSources(rows: unknown[]): InsuranceSource[] {
  const seen = new Set<string>();
  const result: InsuranceSource[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const url = safePublicUrl(item.link || item.url || item.website);
    const title = typeof item.title === "string" ? item.title.trim().slice(0, 300) : "";
    if (!url || !title || seen.has(url)) continue;
    seen.add(url);
    const snippet = [item.snippet, item.content, item.description].find(value => typeof value === "string") as string | undefined;
    result.push({ title, url, snippet: (snippet || "").slice(0, 2000), published: typeof item.date === "string" ? item.date.slice(0, 100) : null });
    if (result.length === 10) break;
  }
  return result;
}

export async function searchPublicWeb(query: string, deps: {
  reserve: (provider: MeteredProvider) => Promise<boolean>;
  fetch?: typeof fetch;
  tavilyKey?: string;
  serpKey?: string;
  ollamaKey?: string;
  maxResults?: number;
}): Promise<Omit<SearchResult, "query">> {
  const request = deps.fetch || fetch;
  const boundedResults = Math.max(1, Math.min(10, Math.floor(deps.maxResults || 10)));
  const warnings: string[] = [];
  const providers: Provider[] = [];
  // Tavily first: its free plan is a hard monthly cap (no overage billing), so it
  // needs no shared reservation against the small paid-provider budget.
  if (deps.tavilyKey) providers.push("tavily");
  if (deps.ollamaKey) providers.push("ollama");
  if (deps.serpKey) providers.push("serpapi");
  if (!providers.length) throw new Error("No existing public search provider is configured");

  for (const provider of providers) {
    const cooldown = providerCooldownUntil.get(provider) || 0;
    if (cooldown > Date.now()) {
      warnings.push(`${provider} is temporarily unavailable`);
      continue;
    }
    if (provider !== "tavily" && !await deps.reserve(provider)) { warnings.push(`${provider} monthly search limit reached`); continue; }
    try {
      let response: Response;
      if (provider === "tavily") {
        response = await request("https://api.tavily.com/search", {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${deps.tavilyKey}` },
          body: JSON.stringify({ query, max_results: boundedResults, search_depth: "basic", topic: "general" }),
          cache: "no-store", signal: AbortSignal.timeout(12000),
        });
      } else if (provider === "serpapi") {
        const params = new URLSearchParams({ engine: "google", q: query, api_key: deps.serpKey!, num: String(boundedResults), hl: "en", gl: "us" });
        response = await request(`https://serpapi.com/search.json?${params}`, { cache: "no-store", signal: AbortSignal.timeout(12000) });
      } else {
        response = await request("https://ollama.com/api/web_search", {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${deps.ollamaKey}` },
          body: JSON.stringify({ query, max_results: boundedResults }), cache: "no-store", signal: AbortSignal.timeout(8000),
        });
      }
      if (!response.ok) {
        warnings.push(`${provider} returned HTTP ${response.status}`);
        providerCooldownUntil.set(provider, Date.now() + (
          [401, 402, 403, 432, 433].includes(response.status) ? 60 * 60_000
            : response.status === 429 ? 10 * 60_000 : 60_000
        ));
        continue;
      }
      const payload = await response.json();
      if (payload.error) {
        warnings.push(`${provider} could not complete this search`);
        continue;
      }
      const rows = provider === "serpapi" ? payload.organic_results : payload.results;
      if (rows != null && !Array.isArray(rows)) { warnings.push(`${provider} returned an invalid result`); continue; }
      return { sources: normalizeSources(rows || []).slice(0, boundedResults), provider, searchedAt: new Date().toISOString(), ...(warnings.length ? { warning: warnings.join("; ") } : {}) };
    } catch {
      warnings.push(`${provider} timed out or could not be reached`);
      providerCooldownUntil.set(provider, Date.now() + 60_000);
    }
  }
  throw new Error(warnings.join("; ") || "Public search is unavailable");
}

export async function searchInsurance(options: SearchOptions, deps: {
  reserve: (provider: MeteredProvider) => Promise<boolean>;
  fetch?: typeof fetch;
  serpKey?: string;
  ollamaKey?: string;
}): Promise<SearchResult> {
  const query = insuranceQuery(options);
  const result = await searchPublicWeb(query, deps);
  return { ...result, query };
}
