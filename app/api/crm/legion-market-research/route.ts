import { NextRequest, NextResponse } from "next/server";
import { runLegionMarketResearch } from "@/lib/legion-market-research";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 45;

/**
 * Owner-gateway-only fresh research for the daily Legion cycle.
 * `/api/crm/:path*` remains protected by the existing CRM Basic Auth middleware.
 */
export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (raw.length > 1000) return NextResponse.json({ error: "Research request is too large" }, { status: 400 });
  let cycleId = "";
  try {
    const body = JSON.parse(raw) as Record<string, unknown>;
    cycleId = typeof body.cycleId === "string" ? body.cycleId : "";
    if (Object.keys(body).some(key => key !== "cycleId")) return NextResponse.json({ error: "Unsupported research request" }, { status: 400 });
  } catch {
    return NextResponse.json({ error: "Invalid research request" }, { status: 400 });
  }
  const result = await runLegionMarketResearch(cycleId);
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
