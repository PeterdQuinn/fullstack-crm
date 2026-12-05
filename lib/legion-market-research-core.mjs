import { createHash } from "node:crypto";

const MARKETS = ["HVAC contractors", "roofing contractors", "flooring contractors", "independent insurance agencies", "plumbing contractors"];

export function legionResearchQuery(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new TypeError("Expected an Arizona calendar day");
  const timestamp = Date.parse(`${day}T12:00:00-07:00`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== day) throw new TypeError("Invalid Arizona calendar day");
  const dayIndex = Math.floor(timestamp / 86_400_000);
  const market = MARKETS[((dayIndex % MARKETS.length) + MARKETS.length) % MARKETS.length];
  return { day, market, query: `Arizona ${market} 2026 market trends hiring expansion customer demand operations technology competitors` };
}

export function normalizeMarketSearchRows(rows, retrievedAt) {
  if (!Array.isArray(rows) || typeof retrievedAt !== "string") return [];
  const seen = new Set();
  return rows.slice(0, 10).flatMap(row => {
    if (!row || typeof row !== "object") return [];
    const item = row;
    let url;
    try {
      url = new URL(item.link || item.url || item.website);
      if (url.protocol !== "https:" || url.username || url.password || url.port || !url.hostname.includes(".")) return [];
      url.hash = "";
      for (const key of [...url.searchParams.keys()]) if (/^utm_|^(gclid|fbclid)$/i.test(key)) url.searchParams.delete(key);
    } catch { return []; }
    const canonical = url.href;
    const title = typeof item.title === "string" ? item.title.trim().slice(0, 240) : "";
    if (!title || seen.has(canonical)) return [];
    seen.add(canonical);
    const parsed = typeof item.date === "string" ? Date.parse(item.date) : NaN;
    return [{
      id: createHash("sha256").update(canonical).digest("hex").slice(0, 16),
      title,
      url: canonical,
      searchSnippet: typeof item.snippet === "string" ? item.snippet.trim().slice(0, 1600) : "",
      searchDateLabel: typeof item.date === "string" ? item.date.slice(0, 100) : null,
      searchPublishedAt: Number.isFinite(parsed) ? new Date(parsed).toISOString() : null,
      retrievedAt,
    }];
  }).slice(0, 5);
}

export function classifyPublicSource(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return "other_public_source"; }
  if (host.endsWith(".gov")) return "official_government";
  if (["acca.org", "phccweb.org", "nahb.org", "nari.org", "azroc.gov", "bls.gov", "census.gov"]
    .some(domain => host === domain || host.endsWith(`.${domain}`))) return "industry_source";
  return "other_public_source";
}
