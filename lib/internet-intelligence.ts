import { extractOutreachFact, OUTREACH_FACT_SIGNAL, type ExtractedFact } from "@/lib/fact-extraction";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { load as loadHtml } from "cheerio";
import { pinnedPublicLookup } from "@/lib/pinned-public-lookup";
import { searchPublicWeb } from "@/lib/insurance/search";
import { reserveInsuranceRequest } from "@/lib/insurance/db";
import { safePublicUrl } from "@/lib/insurance/types";

export type InternetSignalCategory =
  | "reputation" | "hiring" | "expansion" | "advertising"
  | "technology" | "licensing" | "bbb" | "public_records" | "social" | "news" | "website";

export interface InternetObservation {
  category: InternetSignalCategory;
  signal: string;
  value: string;
  numericValue?: number;
  sourceLabel: string;
  sourceUrl: string;
  observedAt: string;
  confidence: "high" | "medium" | "low";
  growthDirection: -1 | 0 | 1;
  identityScore?: number;
  matchReasons?: string[];
  evidenceType?: "verified" | "single_source";
  publishedAt?: string;
  corroborationCount?: number;
}

export interface InternetIntelligence {
  footprintScore: number;
  momentumScore: number;
  momentumLabel: "contracting" | "quiet" | "established" | "growing" | "scaling";
  summary: string;
  observations: InternetObservation[];
  creditsUsed: number;
  provider: "firecrawl" | "company_website" | "deterministic" | "tavily" | "serpapi" | "ollama";
  warning?: string;
}

type LeadIdentity = {
  business_name: string;
  website?: string | null;
  city?: string | null;
  state?: string | null;
  industry?: string | null;
  niche?: string | null;
  phone?: string | null;
  google_rating?: number | string | null;
  google_review_count?: number | string | null;
  technologies?: string | null;
  address?: string | null;
  owner_name?: string | null;
};

type FirecrawlResult = { title?: string; description?: string; url?: string; markdown?: string };

let firecrawlCooldownUntil = 0;
let firecrawlCooldownReason = "";

const POSITIVE = /\b(hiring|join our team|now hiring|opened|opening|new location|expanding|expansion|growing|growth|serving more|acquired|acquisition|award|fastest.growing)\b/i;
const NEGATIVE = /\b(closed|closing|bankruptcy|revoked|suspended|expired|layoff|downsizing|out of business)\b/i;
const ADVERTISING = /\b(ad library|sponsored|google ads|meta pixel|facebook pixel|callrail|campaign|advertis(?:e|ing))\b/i;
const TECHNOLOGY = /\b(servicetitan|housecall pro|jobber|fieldedge|callrail|online booking|schedule online|live chat|financing)\b/i;
const HIRING = /\b(hiring|jobs?|careers?|technician|installer|dispatcher|comfort advisor|sales representative)\b/i;
const EXPANSION = /\b(new location|opened|opening|expanding|expansion|now serving|second location|branch)\b/i;
const SIGNAL_PATTERNS: Array<{ category: InternetSignalCategory; signal: string; pattern: RegExp; direction: -1 | 0 | 1 }> = [
  { category: "hiring", signal: "Hiring activity", pattern: HIRING, direction: 1 },
  { category: "expansion", signal: "Expansion activity", pattern: EXPANSION, direction: 1 },
  { category: "advertising", signal: "Advertising activity", pattern: ADVERTISING, direction: 1 },
  { category: "technology", signal: "Operational technology", pattern: TECHNOLOGY, direction: 1 },
  { category: "bbb", signal: "BBB profile", pattern: /\bBBB\b|Better Business Bureau/i, direction: 0 },
  { category: "licensing", signal: "Contractor license", pattern: /\b(?:contractor )?licen[cs]e(?:d| number| no\.?| #)?\b/i, direction: 0 },
  { category: "public_records", signal: "Public business record", pattern: /\bpermit|business registration|UCC|fleet|registrar of contractors\b/i, direction: 0 },
  { category: "reputation", signal: "Reputation evidence", pattern: /\breviews?|rating|complaints?\b/i, direction: 0 },
];

function keys(): string[] {
  return [...new Set([process.env.FIRECRAWL_API_KEY, process.env.FIRE_CRAWL_API_KEY, process.env.FIRECRAWL_API_KEYS, process.env.FIRECRAWL_KEY]
    .flatMap((value) => String(value || "").split(/[\s,]+/))
    .map((value) => value.trim()).filter(Boolean))];
}

export function isFirecrawlConfigured(): boolean { return keys().length > 0; }

export function isPublicIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
    || (a === 192 && b === 0 && c === 0) || (a === 192 && b === 0 && c === 2)
    || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113) || a >= 224);
}

function websiteUrl(input: string, rootHost: string) {
  const parsed = new URL(input);
  const normalizedHost = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (parsed.protocol !== "https:" || normalizedHost !== rootHost || parsed.username || parsed.password
    || parsed.port || parsed.hash) throw new Error("Website URL is outside the approved public company domain");
  parsed.hash = "";
  return parsed;
}

async function fetchCompanyHtml(input: string, rootHost: string, redirects = 0): Promise<{ url: string; html: string } | null> {
  const url = websiteUrl(input, rootHost);
  if (isIP(url.hostname)) throw new Error("IP-literal websites are not eligible for research");
  const addresses = await lookup(url.hostname, { family: 4, all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicIpv4(item.address))) {
    throw new Error("Website DNS did not resolve exclusively to public IPv4 addresses");
  }
  const selected = addresses[0];
  return new Promise((resolve, reject) => {
    const request = httpsRequest({
      hostname: url.hostname, servername: url.hostname, method: "GET", path: `${url.pathname}${url.search}`,
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "FullStackPublicResearch/1.0" },
      lookup: pinnedPublicLookup(selected.address, 4),
      timeout: 8000,
    }, response => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;
        response.resume();
        if (!location || redirects >= 3) return resolve(null);
        let next: URL;
        try { next = new URL(location, url); websiteUrl(next.href, rootHost); }
        catch { return reject(new Error("Company website redirect was outside the approved domain")); }
        return resolve(fetchCompanyHtml(next.href, rootHost, redirects + 1));
      }
      const contentType = String(response.headers["content-type"] || "").toLowerCase();
      if (status < 200 || status >= 300 || !/^(text\/html|application\/xhtml\+xml)(?:;|$)/.test(contentType)) {
        response.resume(); return resolve(null);
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on("data", (chunk: Buffer | string) => {
        const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += value.length;
        if (bytes > 1_000_000) { request.destroy(new Error("Company website page exceeded the 1 MB research limit")); return; }
        chunks.push(value);
      });
      response.on("end", () => resolve({ url: url.href, html: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("Company website request timed out")));
    request.on("error", reject);
    request.end();
  });
}

function publicResearchUrl(input: string): URL | null {
  const safe = safePublicUrl(input);
  if (!safe) return null;
  try {
    const url = new URL(safe);
    if (url.protocol !== "https:" || url.port || isIP(url.hostname)) return null;
    url.hash = "";
    return url;
  } catch { return null; }
}

/** Retrieve third-party search results only after HTTPS, DNS and redirect checks. */
async function fetchPublicResearchHtml(input: string, redirects = 0): Promise<{ url: string; html: string } | null> {
  const url = publicResearchUrl(input);
  if (!url || redirects > 2) return null;
  const addresses = await lookup(url.hostname, { family: 4, all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicIpv4(item.address))) return null;
  const selected = addresses[0];
  return new Promise((resolve, reject) => {
    const request = httpsRequest({
      hostname: url.hostname, servername: url.hostname, method: "GET", path: `${url.pathname}${url.search}`,
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "FullStackPublicResearch/1.0" },
      lookup: pinnedPublicLookup(selected.address, 4), timeout: 8000,
    }, response => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;
        response.resume();
        if (!location || redirects >= 2) return resolve(null);
        let next: URL;
        try { next = new URL(location, url); if (!publicResearchUrl(next.href)) return resolve(null); }
        catch { return resolve(null); }
        return resolve(fetchPublicResearchHtml(next.href, redirects + 1));
      }
      const contentType = String(response.headers["content-type"] || "").toLowerCase();
      if (status < 200 || status >= 300 || !/^(text\/html|application\/xhtml\+xml)(?:;|$)/.test(contentType)) {
        response.resume(); return resolve(null);
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on("data", (chunk: Buffer | string) => {
        const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += value.length;
        if (bytes > 400_000) { request.destroy(new Error("Public research page exceeded the byte limit")); return; }
        chunks.push(value);
      });
      response.on("end", () => resolve({ url: url.href, html: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("Public research page timed out")));
    request.on("error", reject);
    request.end();
  });
}

async function directCompanyWebsiteResearch(lead: LeadIdentity, previous: InternetObservation[], observedAt: string,
  baseline: InternetObservation[], warning?: string): Promise<InternetIntelligence> {
  const rootHost = host(lead.website);
  const pages: FirecrawlResult[] = [];
  const errors: string[] = [];
  if (rootHost) {
    try {
      const first = await fetchCompanyHtml(`https://${rootHost}/`, rootHost);
      if (first) {
        const $ = loadHtml(first.html);
        const title = $("title").first().text().trim();
        const description = $("meta[name='description']").attr("content")?.trim() || "";
        $("script,style,nav,footer,header,svg,noscript,iframe").remove();
        const markdown = $("body").text().replace(/\s+/g, " ").trim().slice(0, 20_000);
        const rootPage = { url: first.url, title, description, markdown };
        const identity = identityMatch(lead, rootPage);
        const identityConfirmed = identity.reasons.some(reason => ["business name", "phone", "address", "owner"].includes(reason));
        if (!identityConfirmed) {
          errors.push("The public website did not independently confirm this business identity");
        } else {
          pages.push(rootPage);

          const candidates = new Map<string, number>();
          $("a[href]").each((_index, anchor) => {
            try {
              const target = new URL($(anchor).attr("href") || "", first.url);
              websiteUrl(target.href, rootHost);
              if (!/^\/(?:about|services?|careers?|jobs?|locations?|contact|our-team|team|financing|schedule|booking)(?:\/|$)/i.test(target.pathname)) return;
              candidates.set(target.href, (candidates.get(target.href) ?? 0) + 1);
            } catch { /* Ignore off-domain, unsafe, and malformed links. */ }
          });
          const links = [...candidates.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([href]) => href);
          const results = await Promise.allSettled(links.map(link => fetchCompanyHtml(link, rootHost)));
          for (const result of results) {
            if (result.status === "rejected") { errors.push("A same-domain company page could not be safely retrieved"); continue; }
            if (!result.value) continue;
            const $page = loadHtml(result.value.html);
            const pageTitle = $page("title").first().text().trim();
            const pageDescription = $page("meta[name='description']").attr("content")?.trim() || "";
            $page("script,style,nav,footer,header,svg,noscript,iframe").remove();
            pages.push({ url: result.value.url, title: pageTitle, description: pageDescription,
              markdown: $page("body").text().replace(/\s+/g, " ").trim().slice(0, 20_000) });
          }
        }
      }
    } catch {
      errors.push("The official company website could not be safely retrieved");
    }
  }
  const observations = [...baseline];
  for (const page of pages) observations.push(...observationsFromPage(lead, page, observedAt));
  try {
    const sourcePages = pages.map(page => ({ url: page.url!, markdown: `${page.title || ""}. ${page.description || ""} ${page.markdown || ""}` }));
    const extracted = await extractOutreachFact(lead, sourcePages);
    if (extracted) observations.push(...observationsFromExtractedFact(lead, extracted, pages, observedAt));
  } catch { errors.push("Evidence-based outreach extraction was unavailable"); }
  const unique = corroborateObservations([...new Map(observations.map(item => [`${item.category}:${item.sourceUrl}:${item.signal}:${item.value}`, item])).values()]);
  const scores = scoreInternetIntelligence(unique, lead, previous);
  const finalWarning = [warning, ...errors].filter(Boolean).join("; ") || undefined;
  return { ...scores, observations: unique, creditsUsed: 0, provider: pages.length ? "company_website" : "deterministic",
    summary: pages.length ? `Public company website reviewed: ${pages.length} page(s).` : "No public company website evidence was retrieved; no business need is inferred.",
    warning: finalWarning };
}

function identityConfirmed(lead: LeadIdentity, page: FirecrawlResult) {
  return identityMatch(lead, page).reasons.some(reason => ["business name", "phone", "address", "owner"].includes(reason));
}

/** Existing capped Ollama/SerpAPI search fallback for when Firecrawl is unavailable. */
async function searchBackedResearch(lead: LeadIdentity, previous: InternetObservation[], observedAt: string,
  baseline: InternetObservation[], firecrawlWarning: string): Promise<InternetIntelligence> {
  const query = `${lead.business_name} ${[lead.city, lead.state, lead.industry, lead.niche].filter(Boolean).join(" ")} hiring expansion service operations software workflow automation`;
  let found: Awaited<ReturnType<typeof searchPublicWeb>>;
  try {
    found = await searchPublicWeb(query, {
      reserve: reserveInsuranceRequest,
      tavilyKey: process.env.TAVILY_API_KEY,
      serpKey: process.env.SERPAPI_API_KEY,
      ollamaKey: process.env.PRODUCERFORGE_OLLAMA_API_KEY,
      maxResults: 5,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Existing public search providers are unavailable";
    return directCompanyWebsiteResearch(lead, previous, observedAt, baseline,
      `${firecrawlWarning}; existing web-search fallback unavailable (${reason})`);
  }

  const candidates = found.sources.filter(source => {
    const url = publicResearchUrl(source.url);
    if (!url) return false;
    const result = { url: url.href, title: source.title, description: source.snippet };
    return identityMatch(lead, result).accepted;
  }).slice(0, 5);
  const retrieved = await Promise.allSettled(candidates.map(async candidate => {
    const response = await fetchPublicResearchHtml(candidate.url);
    if (!response) return null;
    const $ = loadHtml(response.html);
    const title = $("title").first().text().trim().slice(0, 240) || candidate.title;
    const description = $("meta[name='description']").attr("content")?.trim() || "";
    $("script,style,nav,footer,header,svg,noscript,iframe,form").remove();
    const page: FirecrawlResult = { url: response.url, title, description,
      markdown: $("body").text().replace(/\s+/g, " ").trim().slice(0, 20_000) };
    return identityConfirmed(lead, page) ? page : null;
  }));
  const pages: FirecrawlResult[] = [];
  let retrievalFailures = 0;
  let identityMismatches = 0;
  for (const item of retrieved) {
    if (item.status === "rejected") { retrievalFailures++; continue; }
    if (item.value) pages.push(item.value);
    else identityMismatches++;
  }
  if (!pages.length) {
    const outcome = candidates.length
      ? `${candidates.length} search candidates; 0 retrieved pages passed business-identity verification`
      : "public web search returned no identity-matched company sources";
    return directCompanyWebsiteResearch(lead, previous, observedAt, baseline,
      `${firecrawlWarning}; ${found.provider} search ${outcome}`);
  }

  const observations = [...baseline];
  for (const page of pages) observations.push(...observationsFromPage(lead, page, observedAt));
  const errors = [firecrawlWarning, found.warning,
    retrievalFailures ? `${retrievalFailures} public source pages could not be retrieved` : null,
    identityMismatches ? `${identityMismatches} search candidates did not confirm business identity` : null,
  ].filter(Boolean);
  try {
    const extracted = await extractOutreachFact(lead, pages.map(page => ({ url: page.url!, markdown: `${page.title || ""}. ${page.description || ""} ${page.markdown || ""}` })));
    if (extracted) observations.push(...observationsFromExtractedFact(lead, extracted, pages, observedAt));
    else {
      errors.push("AI fact extraction found no usable source-grounded fact");
    }
  } catch {
    errors.push("AI fact extraction was unavailable");
  }
  const unique = corroborateObservations([...new Map(observations.map(item => [`${item.category}:${item.sourceUrl}:${item.signal}:${item.value}`, item])).values()]);
  const scores = scoreInternetIntelligence(unique, lead, previous);
  return { ...scores, observations: unique, creditsUsed: 0, provider: found.provider,
    summary: `${found.provider} search retrieved ${pages.length} identity-confirmed public source page(s).`,
    warning: errors.length ? errors.join("; ").slice(0, 600) : undefined };
}

async function firecrawl(path: string, body: Record<string, unknown>) {
  if (Date.now() < firecrawlCooldownUntil) {
    throw new Error(`Firecrawl provider cooldown is active (${firecrawlCooldownReason || "temporarily unavailable"})`);
  }
  const available = keys();
  let lastError = "Firecrawl is not configured";
  let cooldownMs = 0;
  for (const key of available) {
    try {
      const response = await fetch(`https://api.firecrawl.dev/v2/${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(25_000),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.ok && payload.success !== false) return payload;
      lastError = `Firecrawl ${response.status}: ${payload.error || "request failed"}`;
      if (response.status === 401 || response.status === 403) cooldownMs = Math.max(cooldownMs, 60 * 60_000);
      else if (response.status === 402) cooldownMs = Math.max(cooldownMs, 60 * 60_000);
      else if (response.status === 429) cooldownMs = Math.max(cooldownMs, 10 * 60_000);
      else cooldownMs = Math.max(cooldownMs, 60_000);
      if (response.status !== 401 && response.status !== 402 && response.status !== 429) break;
    } catch { lastError = "Firecrawl transport failed"; cooldownMs = Math.max(cooldownMs, 60_000); }
  }
  if (cooldownMs) {
    firecrawlCooldownUntil = Date.now() + cooldownMs;
    firecrawlCooldownReason = cooldownMs >= 60 * 60_000 ? "authorization or quota failure" : "provider or network failure";
  }
  throw new Error(lastError);
}

function host(website?: string | null): string {
  const candidate = String(website || "").trim();
  // Imports commonly encode absent websites as text. Treat these as missing;
  // URL() accepts `https://null`, which otherwise creates false company-site
  // observations and can make unrelated results appear domain-matched.
  if (!candidate || /^(?:null|undefined|n\/?a|none|unknown|-)$/i.test(candidate)) return "";
  try {
    const parsed = new URL(/^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (!hostname || hostname === "null" || hostname === "undefined" || !hostname.includes(".")) return "";
    return hostname;
  }
  catch { return ""; }
}

const normalized = (value: unknown) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const phoneDigits = (value: unknown) => String(value || "").replace(/\D/g, "").slice(-10);

function sourceDomain(value: string) {
  const hostname = host(value);
  const labels = hostname.split(".").filter(Boolean);
  if (labels.length <= 2) return hostname;
  const publicSuffix = labels.slice(-2).join(".");
  const twoPartSuffixes = new Set(["co.uk", "org.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "com.br", "com.mx", "co.jp", "co.in", "com.sg", "com.tr", "co.za"]);
  return labels.slice(twoPartSuffixes.has(publicSuffix) ? -3 : -2).join(".");
}

export function identityMatch(lead: LeadIdentity, result: FirecrawlResult) {
  const content = `${result.title || ""} ${result.description || ""} ${result.markdown || ""}`.toLowerCase();
  const resultHost = host(result.url);
  const leadHost = host(lead.website);
  let score = 0;
  const reasons: string[] = [];
  if (leadHost && resultHost && (resultHost === leadHost || resultHost.endsWith(`.${leadHost}`))) { score += 100; reasons.push("company domain"); }
  const business = normalized(lead.business_name);
  if (business.length >= 5 && normalized(content).includes(business)) { score += 40; reasons.push("business name"); }
  const phone = phoneDigits(lead.phone);
  if (phone.length === 10 && phoneDigits(content).includes(phone)) { score += 45; reasons.push("phone"); }
  const city = String(lead.city || "").trim().toLowerCase();
  if (city.length >= 3 && content.includes(city)) { score += 20; reasons.push("city"); }
  const state = String(lead.state || "").trim().toLowerCase();
  if (state.length >= 2 && new RegExp(`\\b${state.replace(/[^a-z]/g, "")}\\b`, "i").test(content)) { score += 8; reasons.push("state"); }
  const owner = normalized(lead.owner_name);
  if (owner.length >= 5 && normalized(content).includes(owner)) { score += 25; reasons.push("owner"); }
  const street = String(lead.address || "").split(",")[0].trim().toLowerCase();
  if (/\d/.test(street) && street.length >= 6 && content.includes(street)) { score += 35; reasons.push("address"); }
  return { score: Math.min(100, score), reasons, accepted: score >= 40 || Boolean(leadHost && resultHost === leadHost) };
}

/** Persist one observation per retrieved source cited by extraction so the
 * existing independent-domain corroboration rule can evaluate it honestly. */
export function observationsFromExtractedFact(
  lead: LeadIdentity,
  extracted: ExtractedFact,
  pages: FirecrawlResult[],
  observedAt: string,
): InternetObservation[] {
  const observations: InternetObservation[] = [];
  for (const sourceUrl of extracted.sourceUrls) {
    const page = pages.find((item) => item.url === sourceUrl);
    if (!page) continue;
    const match = identityMatch(lead, page);
    if (!match.accepted || match.score < 40) continue;
    observations.push({
      category: extracted.category as InternetSignalCategory,
      signal: OUTREACH_FACT_SIGNAL,
      value: extracted.fact,
      sourceLabel: `Extracted from source by ${extracted.provider}`,
      sourceUrl,
      observedAt,
      confidence: "high",
      growthDirection: extracted.growthDirection,
      identityScore: match.score,
      matchReasons: match.reasons,
    });
  }
  return observations;
}

const NON_BUSINESS_HOSTS = /(^|\.)(facebook|instagram|linkedin|yelp|yellowpages|mapquest|bbb|chamberofcommerce|google|bing|duckduckgo|manta|angi|angieslist|homeadvisor|thumbtack|nextdoor|foursquare|crunchbase|indeed|glassdoor)\./i;

/** Discover an official site only when the existing research provider returns
 * an identity-matched result. Directory/social pages are not saved as sites. */
export async function discoverOfficialBusinessWebsite(lead: LeadIdentity): Promise<{ website: string; sourceUrl: string } | null> {
  const identity = `"${lead.business_name}" ${[lead.city, lead.state, "United States"].filter(Boolean).join(" ")} official website`;
  let candidates: FirecrawlResult[] = [];
  try {
    if (!isFirecrawlConfigured()) throw new Error("Firecrawl is not configured");
    const result = await firecrawl("search", { query: identity, limit: 5, sources: ["web"], location: [lead.city, lead.state, "United States"].filter(Boolean).join(","), country: "US", timeout: 10_000 });
    candidates = (result.data?.web || []) as FirecrawlResult[];
  } catch {
    // Firecrawl down or out of credit: use the free/capped public search chain.
    try {
      const found = await searchPublicWeb(identity, { reserve: reserveInsuranceRequest, tavilyKey: process.env.TAVILY_API_KEY,
        serpKey: process.env.SERPAPI_API_KEY, ollamaKey: process.env.PRODUCERFORGE_OLLAMA_API_KEY, maxResults: 5 });
      candidates = found.sources.map(source => ({ url: source.url, title: source.title, description: source.snippet }));
    } catch { return null; }
  }
  for (const candidate of candidates) {
    if (!candidate.url || !/^https?:\/\//i.test(candidate.url)) continue;
    let parsed: URL;
    try { parsed = new URL(candidate.url); } catch { continue; }
    if (NON_BUSINESS_HOSTS.test(parsed.hostname)) continue;
    if (!identityMatch(lead, candidate).accepted) continue;
    return { website: `${parsed.protocol}//${parsed.hostname}`, sourceUrl: candidate.url };
  }
  return null;
}

function publishedDate(text: string): string | undefined {
  const match = text.match(/\b(20\d{2})[-\/]([01]?\d)[-\/]([0-3]?\d)\b|\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+([0-3]?\d),?\s+(20\d{2})\b/i);
  if (!match) return undefined;
  const parsed = new Date(match[0]);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined;
}

function evidenceSentences(text: string, pattern: RegExp): string[] {
  return text.replace(/[#*_`>|]/g, " ").split(/(?<=[.!?])\s+|\n+/).map((line) => line.replace(/\s+/g, " ").trim()).filter((line) => line.length >= 20 && line.length <= 500 && pattern.test(line)).slice(0, 2);
}

function categoryFor(text: string, url: string): InternetSignalCategory {
  if (/bbb\.org/i.test(url)) return "bbb";
  if (/permit|ucc|fleet|\.gov|secretary.of.state|business.entity/i.test(`${text} ${url}`)) return "public_records";
  if (/license|contractor|registrar|roc\.|\.gov/i.test(`${text} ${url}`)) return "licensing";
  if (/facebook\.com|instagram\.com|youtube\.com|tiktok\.com/i.test(url)) return "social";
  if (HIRING.test(text) || /indeed|ziprecruiter|glassdoor|linkedin\.com\/jobs/i.test(url)) return "hiring";
  if (EXPANSION.test(text)) return "expansion";
  if (ADVERTISING.test(text)) return "advertising";
  if (TECHNOLOGY.test(text)) return "technology";
  if (/review|rating|complaint|yelp/i.test(`${text} ${url}`)) return "reputation";
  return "news";
}

function observationsFromPage(lead: LeadIdentity, result: FirecrawlResult, observedAt: string): InternetObservation[] {
  if (!result.url) return [];
  const content = `${result.title || ""}. ${result.description || ""} ${result.markdown || ""}`.replace(/\s+/g, " ").trim();
  if (!content) return [];
  const identity = identityMatch(lead, result);
  if (!identity.accepted) return [];
  const source = (() => { try { return new URL(result.url!).hostname.replace(/^www\./, ""); } catch { return "Web result"; } })();
  const authoritative = /bbb\.org|\.gov(?:\/|$)/i.test(result.url) || host(result.url) === host(lead.website);
  const found: InternetObservation[] = [];
  for (const spec of SIGNAL_PATTERNS) for (const sentence of evidenceSentences(content, spec.pattern)) found.push({
    category: spec.category, signal: spec.signal, value: sentence, sourceLabel: source,
    sourceUrl: result.url, observedAt, publishedAt: publishedDate(sentence),
    confidence: authoritative ? "high" : "medium", growthDirection: NEGATIVE.test(sentence) ? -1 : spec.direction,
    identityScore: identity.score, matchReasons: identity.reasons,
    evidenceType: authoritative ? "verified" : "single_source", corroborationCount: 1,
  });
  if (!found.length) found.push({ category: categoryFor(content, result.url), signal: result.title || "Internet mention", value: (result.description || result.markdown || result.title || "").slice(0, 600), sourceLabel: source, sourceUrl: result.url, observedAt, publishedAt: publishedDate(content), confidence: authoritative ? "high" : "medium", growthDirection: NEGATIVE.test(content) ? -1 : POSITIVE.test(content) ? 1 : 0, identityScore: identity.score, matchReasons: identity.reasons, evidenceType: authoritative ? "verified" : "single_source", corroborationCount: 1 });
  return found;
}

export function corroborateObservations(items: InternetObservation[]): InternetObservation[] {
  const sourcesBySignal = new Map<string, Set<string>>();
  for (const item of items) {
    const key = `${item.category}:${normalized(item.signal)}:${normalized(item.value)}`;
    const sources = sourcesBySignal.get(key) || new Set<string>(); sources.add(sourceDomain(item.sourceUrl)); sourcesBySignal.set(key, sources);
  }
  // "Verified" must mean two independent sources actually agreed. The previous
  // `count >= 2 || confidence === "high"` stamped every single-source scrape as
  // verified, which marked 41 of 41 review-page fragments as corroborated fact.
  return items.map((item) => { const count = sourcesBySignal.get(`${item.category}:${normalized(item.signal)}:${normalized(item.value)}`)?.size || 1; return { ...item, corroborationCount: count, evidenceType: count >= 2 ? "verified" : "single_source", confidence: count >= 2 ? "high" : item.confidence }; });
}

export function buildCallPreparation(lead: LeadIdentity, observations: InternetObservation[], momentumLabel?: string) {
  const verified = observations.filter((item) => item.evidenceType === "verified").sort((a, b) => (b.identityScore || 0) - (a.identityScore || 0));
  const leadSignal = verified.find((item) => item.growthDirection > 0) || verified[0];
  const detail = leadSignal?.value;
  const questions = [
    observations.some((item) => item.category === "hiring") ? "As you add people, which part of scheduling or follow-up is becoming hardest to keep consistent?" : "What part of scheduling, dispatch, estimates, or follow-up takes the most manual work?",
    observations.some((item) => item.category === "expansion") ? "What process will become the bottleneck as the company expands?" : "If call volume increased next month, what process would break first?",
    observations.some((item) => item.category === "technology") ? "Which systems does the team enter the same customer information into more than once?" : "What software runs the operation today, and where are the gaps between those tools?",
  ];
  return { momentumLabel: momentumLabel || "unknown", verifiedSignals: verified.slice(0, 5), opener: detail ? `I was researching ${lead.business_name} and found that ${detail.replace(/[.!]+$/, "")}. How is that affecting the way you handle growth operationally?` : `I was looking at ${lead.business_name} and wanted to understand how you currently handle scheduling, follow-up, and daily operations.`, questions };
}

// Anything returned here is pasted verbatim into a stranger's inbox after the
// words "Noticed this about your company:". Scraped page text arrives as
// truncated fragments and shouting marketing banners, so a detail must read as
// a finished sentence before it is allowed anywhere near an email. Returning
// undefined is always safe: the generic opener is used instead.
const COMPLETE_SENTENCE = /^[A-Z][^\n]{39,179}[.!?]$/;

export function usableOutreachDetail(value: string | undefined): boolean {
  const detail = (value || "").trim();
  if (!COMPLETE_SENTENCE.test(detail)) return false;
  if (/[A-Z]{6,}/.test(detail)) return false;
  if (/\b(?:and|or|the|to|for|with|of|a|an|in|on|at|that|which)$/i.test(detail.replace(/[.!?]+$/, "").trim())) return false;
  return true;
}

// Only an LLM-extracted fact may be pasted into outreach. Keyword-matched
// observations stay internal: on live data they surfaced BBB disclaimers,
// directory listing titles and the company's own slogans, all of which read as
// proof that nobody actually looked. The sentence gate still applies on top.
export function verifiedOutreachDetail(observations: InternetObservation[]): string | undefined {
  const facts = observations.filter((item) => item.signal === OUTREACH_FACT_SIGNAL && usableOutreachDetail(item.value));
  return facts.find((item) => item.growthDirection > 0)?.value || facts[0]?.value;
}

export function scoreInternetIntelligence(observations: InternetObservation[], lead: LeadIdentity, previous: InternetObservation[] = []) {
  const categories = new Set(observations.map((item) => item.category));
  const positive = observations.filter((item) => item.growthDirection === 1).length;
  const negative = observations.filter((item) => item.growthDirection === -1).length;
  const reviewCount = Number(lead.google_review_count || 0);
  const previousReviews = previous.filter((item) => item.signal === "Google review count").sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0]?.numericValue;
  const reviewGrowth = previousReviews != null ? reviewCount - previousReviews : 0;
  const footprintScore = Math.max(0, Math.min(100,
    categories.size * 8 + Math.min(20, Math.round(Math.log10(reviewCount + 1) * 8)) +
    (host(lead.website) ? 12 : 0) + (lead.technologies ? 8 : 0) + observations.length));
  const momentumScore = Math.max(-100, Math.min(100,
    positive * 12 - negative * 18 + Math.min(25, Math.max(-25, reviewGrowth)) +
    (categories.has("hiring") ? 12 : 0) + (categories.has("expansion") ? 15 : 0) +
    (categories.has("advertising") ? 7 : 0) + (categories.has("technology") ? 6 : 0)));
  const momentumLabel = momentumScore >= 60 ? "scaling" : momentumScore >= 25 ? "growing" : footprintScore >= 55 ? "established" : momentumScore < 0 ? "contracting" : "quiet";
  return { footprintScore, momentumScore, momentumLabel } as const;
}

export async function researchInternetPresence(lead: LeadIdentity, previous: InternetObservation[] = []): Promise<InternetIntelligence> {
  const observedAt = new Date().toISOString();
  const observations: InternetObservation[] = [];
  const reviewCount = Number(lead.google_review_count || 0);
  if (Number.isFinite(reviewCount) && reviewCount > 0) observations.push({ category: "reputation", signal: "Google review count", value: String(reviewCount), numericValue: reviewCount, sourceLabel: "Google Places", sourceUrl: "https://www.google.com/maps", observedAt, confidence: "high", growthDirection: 0 });
  const domain = host(lead.website);
  if (domain) observations.push({ category: "website", signal: "Company website", value: domain, sourceLabel: "Company website", sourceUrl: `https://${domain}`, observedAt, confidence: "high", growthDirection: 0 });

  if (!isFirecrawlConfigured()) {
    return searchBackedResearch(lead, previous, observedAt, observations, "Firecrawl is not configured; used the existing public-search fallback.");
  }

  const identity = `"${lead.business_name}" ${[lead.city, lead.state].filter(Boolean).join(" ")}`;
  const queries = [
    `${identity} ("request service" OR "request an estimate" OR "schedule service" OR online booking OR customer portal OR dispatch OR "field service software")`,
    `${identity} (hiring OR careers OR jobs OR technician OR dispatcher)`,
    `${identity} (expanding OR "new location" OR "now serving" OR award OR acquisition OR Facebook OR Instagram OR YouTube)`,
    `${identity} (ads OR advertising OR CallRail OR ServiceTitan OR Jobber OR estimate follow-up OR "lead management")`,
  ];
  let creditsUsed = 0;
  const settled = await Promise.allSettled(queries.map((query) => firecrawl("search", { query, limit: 5, sources: ["web"], location: [lead.city, lead.state, "United States"].filter(Boolean).join(","), country: "US", timeout: 15_000 })));
  const errors: string[] = [];
  let successfulSearches = 0;
  const acceptedPages = new Map<string, FirecrawlResult>();
  // Search snippets often omit the exact name/location needed by identityMatch.
  // Always include the business's declared website so research does not depend
  // on a third-party search result repeating enough identity tokens.
  const ownDomain = host(lead.website);
  if (ownDomain && !/^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(ownDomain)) {
    acceptedPages.set(`https://${ownDomain}/`, { url: `https://${ownDomain}/`, title: lead.business_name });
  }
  for (const item of settled) {
    if (item.status === "rejected") { errors.push("A Firecrawl source search failed"); continue; }
    successfulSearches++;
    creditsUsed += Number(item.value.creditsUsed || 0);
    for (const result of item.value.data?.web || []) {
      if (result.url && identityMatch(lead, result).accepted) acceptedPages.set(result.url, result);
    }
  }
  // Do not mark a lead researched when every provider search failed (for
  // example, expired credentials or exhausted quota). Empty successful search
  // results remain a valid, evidence-free research outcome.
  if (successfulSearches === 0) {
    return searchBackedResearch(lead, previous, observedAt, observations,
      "Firecrawl source search was unavailable; used the existing capped public-search fallback.");
  }
  // Search discovers candidates; full-page scrape supplies the actual evidence.
  const candidatesToScrape = [...acceptedPages.values()].sort((a, b) => Number(host(b.url) === ownDomain) - Number(host(a.url) === ownDomain)).slice(0, 5);
  const pageResults = await Promise.allSettled(candidatesToScrape.map(async (candidate) => {
    const scraped = await firecrawl("scrape", { url: candidate.url, formats: ["markdown"], onlyMainContent: true, maxAge: 604800000, timeout: 15_000, removeBase64Images: true, blockAds: true });
    return { ...candidate, markdown: scraped.data?.markdown || candidate.markdown };
  }));
  const scrapedPages: { url: string; markdown?: string }[] = [];
  for (const result of pageResults) {
    if (result.status === "rejected") { errors.push(String(result.reason)); continue; }
    observations.push(...observationsFromPage(lead, result.value, observedAt));
    if (result.value.url) scrapedPages.push({ url: result.value.url, markdown: result.value.markdown });
  }
  // One reading pass over the same pages. This is the only observation allowed
  // into outreach copy; everything above it is keyword-matched and stays
  // internal to the call queue and research page.
  try {
    const extracted = await extractOutreachFact(lead, scrapedPages);
    if (extracted) observations.push(...observationsFromExtractedFact(lead, extracted, scrapedPages, observedAt));
  } catch (error) { errors.push(`Outreach fact extraction failed: ${error instanceof Error ? error.message : String(error)}`); }
  if (domain) {
    try {
      const mapped = await firecrawl("map", { url: `https://${domain}`, limit: 100, sitemap: "include", includeSubdomains: false, ignoreQueryParameters: true, timeout: 20_000 });
      const links = (mapped.links || []).map((item: string | { url?: string }) => typeof item === "string" ? item : item.url).filter(Boolean);
      observations.push({ category: "website", signal: "Website page count", value: String(links.length), numericValue: links.length, sourceLabel: "Firecrawl site map", sourceUrl: `https://${domain}`, observedAt, confidence: "high", growthDirection: 0 });
    } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    try {
      const response = await fetch(`https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(domain)}/*&output=json&fl=timestamp,original,statuscode&filter=statuscode:200&filter=mimetype:text/html&collapse=digest&limit=2&from=2000`, { signal: AbortSignal.timeout(12_000) });
      const rows = await response.json();
      const captures = Array.isArray(rows) ? rows.slice(1) : [];
      for (const row of captures) if (Array.isArray(row) && /^\d{14}$/.test(row[0])) {
        const timestamp = String(row[0]);
        const iso = `${timestamp.slice(0,4)}-${timestamp.slice(4,6)}-${timestamp.slice(6,8)}T${timestamp.slice(8,10)}:${timestamp.slice(10,12)}:${timestamp.slice(12,14)}Z`;
        observations.push({ category: "website", signal: "Historical website capture", value: `Website archived on ${iso.slice(0, 10)}`, sourceLabel: "Internet Archive", sourceUrl: `https://web.archive.org/web/${timestamp}/${row[1]}`, observedAt, publishedAt: iso, confidence: "high", growthDirection: 0, identityScore: 100, matchReasons: ["company domain"], evidenceType: "verified", corroborationCount: 1 });
      }
    } catch (error) { errors.push(`Internet Archive: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const unique = corroborateObservations([...new Map(observations.map((item) => [`${item.category}:${item.sourceUrl}:${item.signal}:${item.value}`, item])).values()]);
  const scores = scoreInternetIntelligence(unique, lead, previous);
  const highlights = unique.filter((item) => item.growthDirection !== 0).slice(0, 3).map((item) => item.signal);
  return { ...scores, observations: unique, creditsUsed, provider: "firecrawl", summary: highlights.length ? `${scores.momentumLabel}: ${highlights.join("; ")}` : `${scores.momentumLabel}: ${unique.length} dated internet signals recorded.`, warning: errors.length ? `${errors.length} source searches were unavailable; available evidence was preserved.` : undefined };
}
