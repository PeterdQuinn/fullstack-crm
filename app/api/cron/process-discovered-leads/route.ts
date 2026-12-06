import { withAutomationRun } from "@/lib/automation-runs";
import { withAiBudget } from "@/lib/ai-budget";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { scoreLead, FALLBACK_PAIN_POINT } from "@/lib/ai-scoring";
import { FALLBACK_SCORE } from "@/lib/score-thresholds";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// Hobby caps function execution at 60s regardless of a higher value here —
// declaring 300 did not buy 300, it just hid the ceiling. Batch sizes below
// are tuned to finish inside this window.
export const maxDuration = 60;

async function handleGET(req: NextRequest) {
  // Verify cron secret (required for security)
  const authHeader = req.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret) {
    console.error("CRON_SECRET not set - cron jobs disabled for security");
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    console.log("🔄 Starting discovered leads processor...");
    // Small bounded batches keep provider calls inside Vercel's hard runtime
    // limit. Each record is persisted independently so a timeout resumes safely.
    const deadlineAt = Date.now() + 35_000;

    const BATCH = 3;
    const { data: foundingTenantId, error: tenantError } = await supabase.rpc("founding_tenant_id");
    if (tenantError || !foundingTenantId) throw new Error("Could not resolve the Full Stack CRM tenant; refusing cross-tenant scoring");
    const staleBefore = new Date(Date.now() - 5 * 60_000).toISOString();
    const staleResult = await supabase.from("automation_runs")
      .update({ status: "failed", result: { error: "Execution exceeded runtime; safely closed as stale before retry" }, finished_at: new Date().toISOString() })
      .eq("stage", "process-discovered-leads").eq("status", "running").lt("started_at", staleBefore).select("id");
    if (staleResult.error) console.error("Could not close stale scoring runs:", staleResult.error.message);
    const staleRunsMarkedFailed = staleResult.data?.length || 0;
    const unscoredQueue = () => supabase.from("leads")
      .select("*,lead_ai_summaries()")
      .eq("tenant_id", foundingTenantId)
      .in("status", ["New", "Needs Data", "Ready for Outreach"]).is("archived_at", null)
      .eq("opt_out", false).eq("bounced", false).eq("complained", false)
      .is("lead_ai_summaries", null)
      .order("outreach_priority", { ascending: false }).order("created_at", { ascending: true }).order("id");
    const { data: pool, error: poolError } = await unscoredQueue().limit(BATCH);
    if (poolError) throw poolError;

    // Leads whose ONLY score is the placeholder written while every provider was
    // down. They are invisible to the anti-join above — they do have a summary
    // row — and the sender excludes an exact 50 as unevaluated, so nothing in
    // the pipeline ever looked at them again.
    //
    // One slot per run is reserved for a placeholder lead THAT HAS AN EMAIL,
    // ahead of the unscored backlog. Those are the only leads in the whole
    // system that a re-score converts straight into a send; behind 45 unscored
    // new leads at three a run they would have waited five days while the
    // sender had nothing to send.
    const placeholderLeads = async (limit: number, mustHaveEmail: boolean) => {
      if (limit <= 0) return [] as any[];
      const { data: placeholders, error: placeholderError } = await supabase
        .from("lead_ai_summaries")
        .select("lead_id")
        .eq("lead_score", FALLBACK_SCORE)
        .eq("main_pain_point", FALLBACK_PAIN_POINT)
        .limit(200);
      if (placeholderError) {
        console.error("Failed to load placeholder scores:", placeholderError);
        throw placeholderError;
      }
      const ids = (placeholders || []).map((row) => row.lead_id);
      if (!ids.length) return [] as any[];

      let query = supabase
        .from("leads")
        .select("*")
        .in("id", ids)
        .is("archived_at", null)
        .eq("opt_out", false)
        .neq("status", "Do Not Contact");
      if (mustHaveEmail) query = query.not("email", "is", null).neq("email", "");
      const { data: stale, error: staleError } = await query
        .eq("tenant_id", foundingTenantId)
        .in("status", ["New", "Needs Data", "Scored"])
        .order("outreach_priority", { ascending: false }).order("updated_at", { ascending: true })
        .limit(limit);
      if (staleError) {
        console.error("Failed to load leads holding a placeholder score:", staleError);
        throw staleError;
      }
      return stale || [];
    };

    const mailablePlaceholders = await placeholderLeads(BATCH, true);
    const unscored = pool.slice(0, BATCH - mailablePlaceholders.length);
    let newLeads = [...mailablePlaceholders, ...unscored];
    // Spare capacity goes to the rest of the placeholder backlog.
    if (newLeads.length < BATCH) {
      const seen = new Set(newLeads.map((l: any) => l.id));
      const rest = await placeholderLeads(BATCH - newLeads.length, false);
      newLeads = [...newLeads, ...rest.filter((l: any) => !seen.has(l.id))];
    }

    if (!newLeads || newLeads.length === 0) {
      console.log("No new leads to process");
      return NextResponse.json({
        success: true,
        processed: 0,
        staleRunsMarkedFailed,
        message: "No new leads to process",
      });
    }

    console.log(`Processing ${newLeads.length} new leads...`);

    let scored = 0;
    let automaticallyQualified = 0;
    let failed = 0;
    let processed = 0;

    for (const lead of newLeads) {
      if (deadlineAt - Date.now() < 5_000) break;
      processed++;
      try {
        // Website enrichment has its own bounded scheduled workflow. Keeping
        // it out of this scoring request prevents one slow business site or a
        // nested website-scrape invocation from consuming the Vercel runtime.
        // scoreLead reloads the current row, so it uses any enrichment already
        // persisted by the earlier enrichment stage.
        console.log(`Scoring ${lead.business_name}...`);
        const score = await withAiBudget(Math.max(1, Math.min(20_000, deadlineAt - Date.now())), () => scoreLead({
          id: lead.id,
          business_name: lead.business_name,
          owner_name: lead.owner_name,
          industry: lead.industry,
          current_software: lead.current_software,
          technologies: lead.technologies,
          short_description: lead.short_description,
        }));

        if (!score || score.provider === "fallback") throw new Error("AI scoring unavailable; lead retained for retry");
        const { error: saveError } = await supabase.rpc("save_automation_score", { p_lead_id: lead.id, p_score: score });
        if (saveError) throw saveError;
        scored++;
        const { data: authorized, error: authorizeError } = await supabase.rpc("authorize_automated_outreach", { p_lead_id: lead.id });
        if (authorizeError) throw authorizeError;
        if (authorized === true) {
          automaticallyQualified++;
          console.log(`Automatically qualified ${lead.business_name} under the owner-authorized evidence policy.`);
        }
      } catch (error) {
        console.error(`Failed to process ${lead.business_name}:`, error);
        failed++;
      }
    }

    console.log(`✅ Processing complete: Scored ${scored}, Failed ${failed}`);

    return NextResponse.json({
      success: failed === 0,
      processed,
      deferred: newLeads.length - processed,
      scraped: 0,
      scored,
      automaticallyQualified,
      failed,
      staleRunsMarkedFailed,
      message: `Processed ${processed} leads: scored ${scored}`,
    });
  } catch (error) {
    console.error("Processor error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Processing failed" },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return withAutomationRun("process-discovered-leads", req, () => handleGET(req));
}
