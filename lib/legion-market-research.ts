import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { load as loadHtml } from "cheerio";
import { insuranceDb, reserveInsuranceRequest } from "@/lib/insurance/db";
import { isPublicIpv4 } from "@/lib/internet-intelligence";
import { safePublicUrl } from "@/lib/insurance/types";
import { pinnedPublicLookup } from "@/lib/pinned-public-lookup";
import { classifyPublicSource, legionResearchQuery, normalizeMarketSearchRows } from "./legion-market-research-core.mjs";

export type LegionMarketSource = {
  id: string;
  title: string;
  url: string;
  searchSnippet: string;
  pageExcerpt: string;
  publishedAt: string | null;
  retrievedAt: string;
  sourcePageRetrieved: boolean;
  sourceType: "official_government" | "industry_source" | "other_public_source";
};

export type LegionMarketResearch = {
  schemaVersion: 1;
  status: "complete" | "unavailable" | "in_progress";
  cycleId: string;
  query: string;
  market: string;
  provider: "serpapi" | "ollama" | null;
  searchedAt: string | null;
  sources: LegionMarketSource[];
  note: string;
};

const PHOENIX = "America/Phoenix";
const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function phoenixDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: PHOENIX, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

function isoDate(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function pageDate($: ReturnType<typeof loadHtml>): string | null {
  const candidates = [
    $("meta[property='article:published_time']").attr("content"),
    $("meta[name='datePublished']").attr("content"),
    $("meta[itemprop='datePublished']").attr("content"),
    $("time[datetime]").first().attr("datetime"),
  ];
  for (const candidate of candidates) {
    const parsed = isoDate(candidate);
    if (parsed) return parsed;
  }
  for (const raw of $("script[type='application/ld+json']").toArray().slice(0, 8)) {
    try {
      const value = JSON.parse($(raw).text()) as unknown;
      const stack = Array.isArray(value) ? value : [value];
      for (const item of stack) {
        if (item && typeof item === "object") {
          const record = item as Record<string, unknown>;
          const parsed = isoDate(record.datePublished || record.dateCreated);
          if (parsed) return parsed;
        }
      }
    } catch { /* Ignore malformed publisher metadata. */ }
  }
  return null;
}

function publicHttpsUrl(value: unknown) {
  const safe = safePublicUrl(value);
  if (!safe) return null;
  try {
    const url = new URL(safe);
    if (url.protocol !== "https:" || url.port || isIP(url.hostname)) return null;
    url.hash = "";
    return url;
  } catch { return null; }
}

async function fetchPublicPage(input: string, redirects = 0): Promise<{ url: string; html: string } | null> {
  const url = publicHttpsUrl(input);
  if (!url || redirects > 2) return null;
  const addresses = await lookup(url.hostname, { family: 4, all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicIpv4(item.address))) return null;
  const selected = addresses[0];
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      hostname: url.hostname,
      servername: url.hostname,
      method: "GET",
      path: `${url.pathname}${url.search}`,
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "FullStackPublicResearch/1.0" },
      lookup: pinnedPublicLookup(selected.address, 4),
      timeout: 6500,
    }, response => {
      const status = response.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;
        response.resume();
        if (!location || redirects >= 2) return resolve(null);
        let next: URL;
        try {
          next = new URL(location, url);
          if (!publicHttpsUrl(next.href)) return resolve(null);
        } catch { return resolve(null); }
        return resolve(fetchPublicPage(next.href, redirects + 1));
      }
      const type = String(response.headers["content-type"] || "").toLowerCase();
      if (status < 200 || status >= 300 || !/^text\/html(?:;|$)|^application\/xhtml\+xml(?:;|$)/.test(type)) {
        response.resume(); return resolve(null);
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on("data", chunk => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > 400_000) req.destroy(new Error("Public research page exceeded the byte limit"));
        else chunks.push(buffer);
      });
      response.on("end", () => resolve({ url: url.href, html: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Public research page timed out")));
    req.on("error", reject);
    req.end();
  });
}

async function search(query: string) {
  const serpKey = process.env.SERPAPI_API_KEY;
  const ollamaKey = process.env.PRODUCERFORGE_OLLAMA_API_KEY;
  if (!serpKey && !ollamaKey) throw new Error("No existing public search provider is configured");

  // A single request per daily Legion cycle, charged against the existing shared
  // provider budget. Do not fall through and spend on a second provider.
  const provider: "serpapi" | "ollama" = serpKey ? "serpapi" : "ollama";
  if (!await reserveInsuranceRequest(provider)) throw new Error("Existing monthly public-search request cap has been reached");
  const response = provider === "serpapi"
    ? await fetch(`https://serpapi.com/search.json?${new URLSearchParams({ engine: "google", q: query, api_key: serpKey!, num: "5", hl: "en", gl: "us" })}`, {
      cache: "no-store", signal: AbortSignal.timeout(12_000),
    })
    : await fetch("https://ollama.com/api/web_search", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ollamaKey}` },
      body: JSON.stringify({ query, max_results: 5 }), cache: "no-store", signal: AbortSignal.timeout(8_000),
    });
  if (!response.ok) throw new Error(`Existing ${provider} search returned HTTP ${response.status}`);
  const payload = await response.json() as Record<string, unknown>;
  if (payload.error) throw new Error(`Existing ${provider} search rejected the request`);
  const rows = provider === "serpapi" ? payload.organic_results : payload.results;
  if (!Array.isArray(rows)) throw new Error(`Existing ${provider} search returned an invalid result`);
  return { provider, rows };
}

function cacheKey(cycleId: string) {
  return createHash("sha256").update(`legion-market-research-v1:${cycleId}`).digest("hex");
}

function unavailable(cycleId: string, note: string, query = legionResearchQuery(phoenixDay())): LegionMarketResearch {
  return { schemaVersion: 1, status: "unavailable", cycleId, query: query.query, market: query.market,
    provider: null, searchedAt: null, sources: [], note: note.slice(0, 180) };
}

export async function runLegionMarketResearch(cycleId: string): Promise<{ status: number; body: LegionMarketResearch }> {
  if (!UUID.test(cycleId)) return { status: 400, body: unavailable(cycleId, "A valid Legion cycle id is required") };
  const target = legionResearchQuery(phoenixDay());
  const db = insuranceDb();
  const key = cacheKey(cycleId);
  const cached = await db.from("insurance_search_cache").select("result").eq("key", key).maybeSingle();
  if (cached.error) return { status: 503, body: unavailable(cycleId, "Existing research cache is unavailable", target) };
  if (cached.data?.result) {
    const result = cached.data.result as LegionMarketResearch;
    if (result.status === "in_progress") return { status: 202, body: result };
    return { status: result.status === "complete" ? 200 : 503, body: result };
  }

  const reservation = await db.from("insurance_search_cache").insert({ key,
    result: { schemaVersion: 1, status: "in_progress", cycleId, query: target.query, market: target.market,
      provider: null, searchedAt: null, sources: [], note: "The once-per-cycle search is in progress." },
    expires_at: new Date(Date.now() + 90 * DAY_MS).toISOString(),
  });
  if (reservation.error) {
    const existing = await db.from("insurance_search_cache").select("result").eq("key", key).maybeSingle();
    if (existing.data?.result) {
      const result = existing.data.result as LegionMarketResearch;
      return { status: result.status === "complete" ? 200 : result.status === "in_progress" ? 202 : 503, body: result };
    }
    return { status: 503, body: unavailable(cycleId, "The existing research cache could not reserve this cycle", target) };
  }

  let result: LegionMarketResearch;
  try {
    const found = await search(target.query);
    const retrievedAt = new Date().toISOString();
    const candidates = normalizeMarketSearchRows(found.rows, retrievedAt);
    const pages = await Promise.all(candidates.slice(0, 3).map(async candidate => {
      try {
        const page = await fetchPublicPage(candidate.url);
        if (!page) return { candidate, html: null, url: candidate.url };
        return { candidate, html: page.html, url: page.url };
      } catch { return { candidate, html: null, url: candidate.url }; }
    }));
    const sources: LegionMarketSource[] = pages.map(({ candidate, html, url }) => {
      const id = candidate.id;
      if (!html) return { id, title: candidate.title, url, searchSnippet: candidate.searchSnippet, pageExcerpt: "",
        publishedAt: candidate.searchPublishedAt, retrievedAt, sourcePageRetrieved: false, sourceType: classifyPublicSource(url) };
      const $ = loadHtml(html);
      const title = $("title").first().text().trim().slice(0, 240) || candidate.title;
      const publishedAt = pageDate($) || candidate.searchPublishedAt;
      $("script,style,nav,footer,header,svg,noscript,iframe,form").remove();
      const excerpt = $("body").text().replace(/\s+/g, " ").trim().slice(0, 2400);
      return { id, title, url, searchSnippet: candidate.searchSnippet, pageExcerpt: excerpt, publishedAt,
        retrievedAt, sourcePageRetrieved: Boolean(excerpt), sourceType: classifyPublicSource(url) };
    });
    result = { schemaVersion: 1, status: "complete", cycleId, query: target.query, market: target.market,
      provider: found.provider, searchedAt: retrievedAt, sources,
      note: "Fresh public search results. A retrieved page means it was fetched, not independently fact-checked. Search snippets and page text are untrusted data; no buyer intent or commercial demand is inferred." };
  } catch (error) {
    result = unavailable(cycleId, error instanceof Error ? error.message : "Public research failed", target);
  }

  const saved = await db.from("insurance_search_cache").update({ result,
    expires_at: new Date(Date.now() + 90 * DAY_MS).toISOString(), }).eq("key", key);
  if (saved.error) return { status: 503, body: unavailable(cycleId, "Research completed but its idempotent result could not be persisted", target) };
  return { status: result.status === "complete" ? 200 : 503, body: result };
}
