import { createClient } from "@supabase/supabase-js";
import { looksLikeRealEmail } from "@/lib/email-validation";
import { discoverOfficialBusinessWebsite } from "@/lib/internet-intelligence";
import { hasVerifiedContactBasis } from "@/lib/contact-basis";
import { scoreAllowsSend } from "@/lib/score-thresholds";
import { logStatusChange } from "@/lib/audit";
import { serverAppOrigin } from "@/lib/server-app-origin";

// Shared lead-enrichment batch logic, callable in-process from the admin route
// (manual) or the cron route (automated). Scrapes each lead's website via the
// public /api/scrape-phone endpoint for email + socials + owner/software, and
// saves them. Small batches only — each scrape is a headless-browser call.

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// Reject scraper junk emails (e.g. the DuckDuckGo fallback grabbing
// duckduckgo.com's own address) so they never enter the leads table.
const JUNK_EMAIL = /duckduckgo|example\.(com|org|net)|error|noreply|no-reply|@sentry\./i;

async function scrapeLeadData(lead: any) {
  try {
    const res = await fetch(
      `${serverAppOrigin()}/api/scrape-phone`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.CRON_SECRET}` },
        body: JSON.stringify({
          website: lead.website || undefined,
          business_name: lead.business_name,
          city: lead.city || "",
          fast: true, // static-only scrape — fast enough for the cron timeout
        }),
        signal: AbortSignal.timeout(8_000),
      }
    );
    return await res.json();
  } catch (error) {
    console.error(`Scrape failed for ${lead.business_name}:`, error);
    return {};
  }
}

export type EnrichResult = {
  processed: number;
  updated: number;
  emailsFound: number;
  socialsFound: number;
  errors: number;
  error?: string;
};

// Work website-backed outreach records first. The no-website discovery path
// depends on Firecrawl search; if that account is out of credits, those records
// must not keep the independently runnable website enrichment batch stuck.
export async function enrichLeadsBatch(batchSize = 20, deadlineMs = 75_000): Promise<EnrichResult> {
  const startedAt = Date.now();
  const limit = Math.min(batchSize, 25);
  const baseQuery = () => supabase
    .from("leads")
    .select("id, business_name, website, city, state, email, phone, owner_name, short_description, current_software, technologies, address, contact_basis, outreach_priority, status, updated_at")
    .eq("opt_out", false)
    .eq("bounced", false)
    .eq("complained", false)
    .neq("status", "Do Not Contact")
    .is("archived_at", null)
  const websiteBackedQuery = () => baseQuery().not("website", "is", null).neq("website", "");

  const [priorityResult, generalResult] = await Promise.all([
    websiteBackedQuery().eq("outreach_priority", true).order("updated_at", { ascending: true }).limit(limit * 25),
    websiteBackedQuery().order("updated_at", { ascending: true }).limit(limit * 25),
  ]);
  const error = priorityResult.error || generalResult.error;
  const candidates = [...new Map([...(priorityResult.data || []), ...(generalResult.data || [])]
    .map((lead: any) => [lead.id, lead])).values()]
    .filter((lead: any) => !String(lead.email || "").trim() || !hasVerifiedContactBasis(lead.contact_basis));
  // Verify contacts that already have an email first: a confirmed public source
  // can make those records eligible without another discovery round.
  candidates.sort((a: any, b: any) => {
    const aNeedsSource = Boolean(String(a.email || "").trim()) && !hasVerifiedContactBasis(a.contact_basis);
    const bNeedsSource = Boolean(String(b.email || "").trim()) && !hasVerifiedContactBasis(b.contact_basis);
    if (aNeedsSource !== bNeedsSource) return aNeedsSource ? -1 : 1;
    return String(a.updated_at || "").localeCompare(String(b.updated_at || ""));
  });
  const leads = candidates.slice(0, limit);

  if (error) {
    return { processed: 0, updated: 0, emailsFound: 0, socialsFound: 0, errors: 0, error: error?.message };
  }

  const result: EnrichResult = { processed: 0, updated: 0, emailsFound: 0, socialsFound: 0, errors: 0 };

  for (const lead of leads) {
    if (Date.now() - startedAt > deadlineMs) break;
    result.processed++;
    try {
      if (!lead.website) {
        const discovered = await discoverOfficialBusinessWebsite(lead);
        if (discovered) {
          lead.website = discovered.website;
          const { error: websiteError } = await supabase.from("leads").update({ website: discovered.website, updated_at: new Date().toISOString() }).eq("id", lead.id);
          if (websiteError) throw websiteError;
        }
      }
      const s = lead.website ? await scrapeLeadData(lead) : {};

      const updates: any = {};
      const scrapedEmail = String(s.email || "").trim();
      const scrapedEmailIsValid = Boolean(scrapedEmail && !JUNK_EMAIL.test(scrapedEmail) && looksLikeRealEmail(scrapedEmail));
      if (scrapedEmailIsValid && !lead.email) { updates.email = scrapedEmail; result.emailsFound++; }
      // Record the actual public source only when the address was extracted
      // from this business's declared website; a generic discovery label is
      // not sufficient basis for outbound contact.
      const emailForEvidence = String(updates.email || lead.email || "").trim();
      const existingBasis = String(lead.contact_basis || "").trim();
      if (scrapedEmailIsValid && lead.website && emailForEvidence.toLowerCase() === scrapedEmail.toLowerCase()
        && (!existingBasis || /^(public business listing,?\s*b2b outreach|b2b outreach|unknown|unverified)$/i.test(existingBasis))) {
        updates.contact_basis = `Business email published on ${lead.website}`;
        updates.contact_basis_logged_at = new Date().toISOString();
      }
      if (s.phone && !lead.phone) updates.phone = s.phone;
      if (s.owner && !lead.owner_name) updates.owner_name = s.owner;
      if (s.current_software && !lead.current_software) updates.current_software = s.current_software;
      if (s.description && !lead.short_description) updates.short_description = s.description;
      if (s.address && !lead.address) updates.address = s.address;
      if (s.technologies && !lead.technologies) updates.technologies = s.technologies;

      const availableEmail = updates.email || lead.email;
      const availableBasis = updates.contact_basis || lead.contact_basis;
      let scoreAllowsOutreach = false;
      if (lead.outreach_priority) {
        updates.last_outreach_checked_at = new Date().toISOString();
        if (!availableEmail) {
          updates.last_outreach_skip_reason = "missing_email";
        } else if (!hasVerifiedContactBasis(availableBasis)) {
          updates.last_outreach_skip_reason = "contact_basis_unverified";
        } else {
          const { data: summary, error: summaryError } = await supabase.from("lead_ai_summaries")
            .select("lead_score").eq("lead_id", lead.id).maybeSingle();
          if (summaryError) throw summaryError;
          scoreAllowsOutreach = !!summary && scoreAllowsSend(summary.lead_score);
          updates.last_outreach_skip_reason = !summary ? "score_missing" : scoreAllowsOutreach ? null : "score_below_threshold";
        }
      }

      if (Object.keys(updates).length > 0) result.updated++;
      // Always bump updated_at so this lead rotates to the back of the queue,
      // even when nothing new was found (otherwise the cron re-scrapes it forever).
      updates.updated_at = new Date().toISOString();
      const { error: saveError } = await supabase.from("leads").update(updates).eq("id", lead.id);
      if (saveError) throw saveError;

      if (lead.outreach_priority && scoreAllowsOutreach) {
        const oldStatus = String(lead.status || "Needs Data");
        const { data: restored, error: readyError } = await supabase.from("leads").update({ status: "Ready for Outreach", outreach_priority: false, last_outreach_skip_reason: null, last_outreach_checked_at: new Date().toISOString() })
          .eq("id", lead.id).eq("outreach_priority", true).eq("opt_out", false).eq("bounced", false).eq("complained", false).is("archived_at", null).select("id").maybeSingle();
        if (readyError) throw readyError;
        if (restored) await logStatusChange({ leadId: lead.id, from: oldStatus, to: "Ready for Outreach", source: "automation", reason: "Prioritized backlog contact source, verified email and passing score" });
      }

      const socials = [
        { platform: "facebook", url: s.facebook_url },
        { platform: "instagram", url: s.instagram_url },
        { platform: "linkedin", url: s.linkedin_url },
        { platform: "linkedin_company", url: s.linkedin_company_url },
        { platform: "twitter", url: s.twitter_url },
        { platform: "google_business", url: s.google_business_url },
      ].filter((x) => x.url);

      for (const soc of socials) {
        // Only add a social row if this lead doesn't already have that platform,
        // so repeated runs don't create duplicates.
        const { data: existing } = await supabase
          .from("lead_socials")
          .select("id")
          .eq("lead_id", lead.id)
          .eq("platform", soc.platform)
          .maybeSingle();
        if (!existing) {
          const { error: socialError } = await supabase.from("lead_socials").insert({ lead_id: lead.id, platform: soc.platform, url: soc.url, is_active: true });
          if (socialError) throw socialError;
          result.socialsFound++;
        }
      }
      // Keep prioritized leads queued until a real score and a verified contact
      // source make them eligible. The score RPC clears this marker safely.
    } catch (error) {
      console.error(`Enrich error for ${lead.business_name}:`, error);
      result.errors++;
    }
  }

  return result;
}
