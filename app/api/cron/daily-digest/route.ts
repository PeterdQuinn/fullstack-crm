import { withAutomationRun } from "@/lib/automation-runs";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/resend";
import { DAILY_SEND_CAP } from "@/lib/automation";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export const maxDuration = 60;

const DIGEST_TO = "owner@fullstackservicesllc.net";

async function countHead(query: any): Promise<number> {
  const result = await query;
  if (result.error) throw new Error(result.error.message);
  return result.count || 0;
}

// Vercel Cron sends GET. A bad or missing secret returns 401 — never a 200.
//
// There used to be an unauthenticated "health check" 200 here. It actively hid
// a real outage: a scheduler with a stale secret got a cheerful 200 and sent no
// digest, so a broken job was indistinguishable from a working one. A wrong
// secret must fail loudly.
async function handleGET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }
  if (req.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return POST(req);
}

export async function POST(req: NextRequest) {
  // Same auth as process-followups.
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }
  if (req.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const end = new Date();
    const start = new Date(end.getTime() - 24 * 60 * 60 * 1000);
    const startIso = start.toISOString();
    const endIso = end.toISOString();

    const base = () => supabase.from("outreach_log");

    // Fire the independent count queries together.
    const [
      newLeads,
      leadsScored,
      opened,
      clicked,
      bounced,
      complained,
      replies,
      meetings,
      suppressed,
      sentRows,
    ] = await Promise.all([
      countHead(
        supabase.from("leads").select("id", { count: "exact", head: true })
          .gte("created_at", startIso).lt("created_at", endIso)
      ),
      countHead(
        supabase.from("lead_ai_summaries").select("id", { count: "exact", head: true })
          .gte("created_at", startIso).lt("created_at", endIso)
      ),
      countHead(base().select("id", { count: "exact", head: true }).gte("opened_at", startIso).lt("opened_at", endIso)),
      countHead(base().select("id", { count: "exact", head: true }).gte("clicked_at", startIso).lt("clicked_at", endIso)),
      countHead(base().select("id", { count: "exact", head: true }).gte("bounced_at", startIso).lt("bounced_at", endIso)),
      // Spam complaints are tracked separately from bounces: a complaint hurts
      // domain reputation far more than a bad address, so during warm-up it
      // needs its own line rather than being folded into "Bounced".
      countHead(base().select("id", { count: "exact", head: true }).eq("status", "complained")
        .gte("sent_at", startIso).lt("sent_at", endIso)),
      countHead(base().select("id", { count: "exact", head: true }).gte("replied_at", startIso).lt("replied_at", endIso)),
      countHead(
        supabase.from("appointments").select("id", { count: "exact", head: true })
          .gte("created_at", startIso).lt("created_at", endIso)
      ),
      // Approximate: leads whose row was updated into a suppressed state in the window.
      // (No dedicated timestamp exists for when opt_out / Do Not Contact was set.)
      countHead(
        supabase.from("leads").select("id", { count: "exact", head: true })
          .or("opt_out.eq.true,status.eq.Do Not Contact")
          .gte("updated_at", startIso).lt("updated_at", endIso)
      ),
      // Emails sent in the window — fetch rows to break down by sequence number.
      supabase.from("outreach_log")
        .select("message_type")
        .eq("channel", "email")
        .gte("sent_at", startIso).lt("sent_at", endIso)
        .then((r) => {
          if (r.error) throw new Error(r.error.message);
          return r.data || [];
        }),
    ]);

    const email1 = sentRows.filter((r: any) => r.message_type === "email_1").length;
    const email2 = sentRows.filter((r: any) => r.message_type === "email_2").length;
    const email3 = sentRows.filter((r: any) => r.message_type === "email_3").length;
    const emailsSent = sentRows.length;

    // Unattended automation is only safe if a broken run reaches a human the
    // same day. automation_runs records every failure; nothing read it until
    // now, so a stage could fail every run and the digest would still look calm.
    const { data: runRows, error: runError } = await supabase
      .from("automation_runs").select("stage,status,result,started_at")
      .gte("started_at", startIso).order("started_at", { ascending: false }).limit(200);
    if (runError) throw new Error(`Could not read automation runs: ${runError.message}`);
    const failedRuns = (runRows || []).filter((r: any) => r.status === "failed");
    // A run left "running" past the longest route budget died mid-execution.
    const stalledRuns = (runRows || []).filter((r: any) =>
      r.status === "running" && Date.parse(r.started_at) < Date.now() - 300_000);
    const screeningRuns = (runRows || []).filter((r: any) =>
      r.stage === "screen-prospects" && r.status === "completed");
    const prospectsScreened = screeningRuns.reduce((sum: number, r: any) =>
      sum + (Number(r.result?.processed) || 0), 0);
    const prospectsQueuedForResearch = screeningRuns.reduce((sum: number, r: any) =>
      sum + (Number(r.result?.researchCandidateCount) || 0), 0);
    const failuresByStage = [...failedRuns, ...stalledRuns].reduce((acc: Record<string, number>, r: any) => {
      acc[r.stage] = (acc[r.stage] || 0) + 1; return acc;
    }, {});
    const firstFailure = failedRuns[0]?.result?.error || failedRuns[0]?.result?.errors?.[0] || null;
    // Silence is the failure mode that looks like success: stages green, nothing sent.
    const { count: mailableNow } = await supabase
      .from("leads").select("*", { count: "exact", head: true })
      .eq("status", "Ready for Outreach").not("email", "is", null).neq("email", "")
      .eq("opt_out", false).eq("bounced", false).is("archived_at", null);

    const dateLabel = end.toISOString().split("T")[0];

    const activity =
      newLeads + leadsScored + prospectsScreened + emailsSent + opened + clicked + bounced + complained + replies + meetings + suppressed;
    const quiet = activity === 0;

    const html = buildHtml({
      dateLabel,
      startIso,
      endIso,
      quiet,
      newLeads,
      leadsScored,
      prospectsScreened,
      prospectsQueuedForResearch,
      emailsSent,
      email1,
      email2,
      email3,
      opened,
      clicked,
      bounced,
      complained,
      replies,
      meetings,
      suppressed,
      dailyCap: DAILY_SEND_CAP,
      failedRuns: failedRuns.length,
      stalledRuns: stalledRuns.length,
      failuresByStage,
      firstFailure,
      mailableNow: mailableNow || 0,
    });

    const brokenStages = Object.keys(failuresByStage);
    const subject = brokenStages.length
      ? `CRM ALERT — ${brokenStages.join(", ")} failing — ${dateLabel}`
      : emailsSent === 0 && (mailableNow || 0) > 0
        ? `CRM ALERT — nothing sent with ${mailableNow} mailable — ${dateLabel}`
        : `CRM Daily Summary — ${dateLabel}`;

    // One digest per day, and a second attempt is a no-op rather than an error.
    //
    // The idempotency key is per-day but the body carries a moving time window,
    // so Resend rejects any re-run with "this idempotency key has been used ...
    // but the request payload differs". That surfaced as a 500, which fails the
    // GitHub Actions step and makes a healthy pipeline look broken — a workflow
    // retry, a manual trigger, or `npm run verify:live` was enough to cause it.
    //
    // A second run means today's digest already went out, which is the outcome
    // the job exists to produce. Report it as success and say so, rather than
    // erroring over work that is already done.
    let alreadySent = false;
    try {
      await sendEmail(DIGEST_TO, subject, html, undefined, `crm-digest-${dateLabel}`);
    } catch (sendError) {
      const message = sendError instanceof Error ? sendError.message : String(sendError);
      if (!/idempotency key/i.test(message)) throw sendError;
      alreadySent = true;
      console.log(`Daily digest for ${dateLabel} was already sent; skipping duplicate.`);
    }

    return NextResponse.json({
      success: true,
      alreadySent,
      sent_to: DIGEST_TO,
      window: { start: startIso, end: endIso },
      metrics: {
        newLeads,
        leadsScored,
        prospectsScreened,
        prospectsQueuedForResearch,
        emailsSent,
        emailBreakdown: { email1, email2, email3 },
        opened,
        clicked,
        bounced,
        replies,
        meetings,
        suppressed,
      },
      quiet,
      notes: {
        reply_classification: "not tracked (computed on-demand in UI, never persisted)",
        cron_errors: "not tracked in DB (only in Vercel logs)",
      },
    });
  } catch (error) {
    console.error("Daily digest error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Daily digest failed" },
      { status: 500 }
    );
  }
}

function buildHtml(d: {
  dateLabel: string;
  startIso: string;
  endIso: string;
  quiet: boolean;
  newLeads: number;
  leadsScored: number;
  prospectsScreened: number;
  prospectsQueuedForResearch: number;
  emailsSent: number;
  email1: number;
  email2: number;
  email3: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
  dailyCap: number;
  replies: number;
  meetings: number;
  suppressed: number;
  failedRuns: number;
  stalledRuns: number;
  failuresByStage: Record<string, number>;
  firstFailure: string | null;
  mailableNow: number;
}): string {
  const brokenStages = Object.entries(d.failuresByStage);
  const healthBanner = brokenStages.length
    ? `<div style="background:#fee2e2;border:1px solid #b91c1c;border-radius:8px;padding:12px;margin-bottom:16px">
         <strong style="color:#7f1d1d">Automation is failing.</strong>
         <p style="margin:6px 0 0">${d.failedRuns} failed run(s)${d.stalledRuns ? ` and ${d.stalledRuns} that died mid-run` : ""} since yesterday: ${brokenStages.map(([stage, n]) => `${stage} (${n})`).join(", ")}.</p>
         ${d.firstFailure ? `<p style="margin:6px 0 0;font-family:monospace;font-size:12px">${String(d.firstFailure).slice(0, 300)}</p>` : ""}
       </div>`
    : d.emailsSent === 0 && d.mailableNow > 0
      ? `<div style="background:#fef3c7;border:1px solid #b45309;border-radius:8px;padding:12px;margin-bottom:16px">
           <strong style="color:#78350f">No email went out.</strong>
           <p style="margin:6px 0 0">Every stage reported success, but ${d.mailableNow} lead(s) were mailable and nothing was sent.</p>
         </div>`
      : "";
  const row = (label: string, value: number | string, indent = false) => `
    <tr>
      <td style="padding:6px 0;color:#555;font-size:14px;${indent ? "padding-left:20px;" : ""}">${label}</td>
      <td style="padding:6px 0;color:#111;font-size:14px;font-weight:600;text-align:right;">${value}</td>
    </tr>`;

  const section = (title: string, rows: string) => `
    <h3 style="margin:24px 0 4px;font-size:13px;letter-spacing:.05em;text-transform:uppercase;color:#888;">${title}</h3>
    <table style="width:100%;border-collapse:collapse;border-top:1px solid #eee;">${rows}</table>`;

  const quietBanner = d.quiet && !healthBanner
    ? `<div style="margin:16px 0;padding:12px 16px;background:#f5f5f4;border-radius:8px;color:#555;font-size:14px;">
         Nothing happened in the last 24 hours — no new leads, emails, replies, or bookings.
         This email is your heartbeat: if it stops arriving, something in the pipeline or the
         digest cron is broken.
       </div>`
    : "";

  return `
  <div style="font-family:-apple-system,Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111;">
    <h1 style="font-size:20px;margin:0 0 2px;">CRM Daily Summary</h1>
    <p style="margin:0;color:#999;font-size:13px;">${d.dateLabel} · last 24 hours</p>
    ${healthBanner}
    ${quietBanner}
    ${section("Pipeline", row("New leads discovered", d.newLeads) + row("Records screened", d.prospectsScreened) + row("Queued for evidence research", d.prospectsQueuedForResearch) + row("Leads scored", d.leadsScored))}
    ${section(
      "Outreach",
      row(`Emails sent (cap ${d.dailyCap}/day)`, d.emailsSent) +
        row("Email 1 (initial)", d.email1, true) +
        row("Email 2 (follow-up)", d.email2, true) +
        row("Email 3 (follow-up)", d.email3, true)
    )}
    ${section(
      "Engagement",
      row("Opened", d.opened) + row("Clicked", d.clicked) + row("Bounced", d.bounced) +
        row("Spam complaints", d.complained) + row("Replies received", d.replies)
    )}
    ${section("Outcomes", row("Meetings booked", d.meetings) + row("Do Not Contact / opted out", d.suppressed))}
    <p style="margin:28px 0 0;color:#bbb;font-size:11px;line-height:1.5;">
      Reply interested/not-interested breakdown and cron error counts are not included —
      neither is persisted in the database yet. "Do Not Contact / opted out" is approximate
      (based on when the lead row was last updated). Full Stack Services LLC · automated digest.
    </p>
  </div>`;
}

export async function GET(req: NextRequest) {
  return withAutomationRun("daily-digest", req, () => handleGET(req));
}
