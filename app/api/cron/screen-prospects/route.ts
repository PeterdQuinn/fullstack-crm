import { withAutomationRun } from "@/lib/automation-runs";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// Screening is deterministic and database-only. Keep the request bounded; AI,
// email delivery and publishing remain in separately gated workflows.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

async function handleGET() {
  const configured = Number(process.env.PROSPECT_SCREEN_BATCH_SIZE) || 1000;
  const batchSize = Math.max(1, Math.min(Math.floor(configured), 1000));
  const { data, error } = await supabase.rpc("screen_prospect_batch", { p_limit: batchSize });
  if (error) {
    console.error("Prospect screening failed:", error.message);
    return NextResponse.json({ success: false, processed: 0, error: "Prospect screening failed" }, { status: 500 });
  }
  return NextResponse.json({
    success: true,
    ...(data || {}),
    batchSize,
    outreachAuthorized: false,
    timestamp: new Date().toISOString(),
  });
}

export async function GET(req: NextRequest) {
  return withAutomationRun("screen-prospects", req, () => handleGET());
}
