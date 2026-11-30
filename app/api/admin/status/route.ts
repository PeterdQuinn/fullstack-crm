import { FALLBACK_SCORE, SCORE_SEND_THRESHOLD } from "@/lib/score-thresholds";
import { DAILY_SEND_CAP } from "@/lib/automation";
import { phoenixDayStartIso } from "@/lib/lead-stats";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);


export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const today = new Date().toISOString().split("T")[0];

    // Overall counts
    const { count: totalLeads } = await supabase
      .from("leads")
      .select("*", { count: "exact", head: true });

    const { count: leadsWithEmail } = await supabase
      .from("leads")
      .select("*", { count: "exact", head: true })
      .not("email", "is", null)
      .neq("email", "");

    const { count: leadsWithPhone } = await supabase
      .from("leads")
      .select("*", { count: "exact", head: true })
      .not("phone", "is", null);

    const { count: leadsWithOwner } = await supabase
      .from("leads")
      .select("*", { count: "exact", head: true })
      .not("owner_name", "is", null);

    // Count unique leads that have been scored (avoid duplicates)
    const { data: scoredLeads } = await supabase
      .from("lead_ai_summaries")
      .select("lead_id");

    const leadsScored = new Set(scoredLeads?.map(s => s.lead_id) || []).size;

    // Count unique leads with high scores
    const { data: highScoreLeads } = await supabase
      .from("lead_ai_summaries")
      .select("lead_id, lead_score")
      .gte("lead_score", SCORE_SEND_THRESHOLD)
      .neq("lead_score", FALLBACK_SCORE);

    const leadsHighScore = new Set(highScoreLeads?.map(s => s.lead_id) || []).size;

    // Email sending stats
    const { count: emailsSentToday } = await supabase
      .from("outreach_log")
      .select("*", { count: "exact", head: true })
      .eq("channel", "email")
      .eq("direction", "outbound")
      .gte("sent_at", phoenixDayStartIso());

    const { count: mailableNow } = await supabase
      .from("leads").select("*", { count: "exact", head: true })
      .eq("status", "Ready for Outreach").not("email", "is", null).neq("email", "")
      .eq("opt_out", false).eq("bounced", false).eq("complained", false)
      .not("contact_basis", "is", null).not("contact_basis", "ilike", "public business listing, b2b outreach")
      .is("archived_at", null);

    const { count: readyAwaitingEmail } = await supabase
      .from("leads").select("*", { count: "exact", head: true })
      .eq("status", "Needs Data").or("email.is.null,email.eq.")
      .is("archived_at", null);

    const { count: missingContactBasis } = await supabase.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("status", "Needs Data").or("contact_basis.is.null,contact_basis.eq.")
      .is("archived_at", null);

    const { count: priorityBacklog } = await supabase.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("outreach_priority", true).is("archived_at", null);

    const { count: emailsSentTotal } = await supabase
      .from("outreach_log")
      .select("*", { count: "exact", head: true })
      .eq("channel", "email");

    return NextResponse.json({
      leads: {
        total: totalLeads,
        withEmail: leadsWithEmail,
        emailPercentage: totalLeads ? Math.round((leadsWithEmail! / totalLeads) * 100) : 0,
        withPhone: leadsWithPhone,
        withOwner: leadsWithOwner,
      },
      scoring: {
        scored: leadsScored,
        highQuality: leadsHighScore,
        readyForOutreach: leadsHighScore,
      },
      email: {
        sentToday: emailsSentToday || 0,
        sentTotal: emailsSentTotal || 0,
        dailyCapacity: DAILY_SEND_CAP,
        remainingToday: Math.max(0, DAILY_SEND_CAP - (emailsSentToday || 0)),
      },
      // Readiness separates contact data requirements from actual sendable
      // status; incomplete contacts remain visible in Needs Data.
      pipeline: {
        mailableNow: mailableNow || 0,
        readyAwaitingEmail: readyAwaitingEmail || 0,
        missingContactBasis: missingContactBasis || 0,
        prioritizedOutreachBacklog: priorityBacklog || 0,
      },
      summary: {
        readyToSend: leadsHighScore,
        needsEmail: totalLeads! - (leadsWithEmail || 0),
        needsScoring: Math.max(0, (leadsWithEmail || 0) - (leadsScored || 0)),
      },
    });
  } catch (error) {
    console.error("Status error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Status check failed" },
      { status: 500 }
    );
  }
}
