import { NextRequest, NextResponse } from "next/server";
import { applyUnsubscribe } from "@/lib/email-suppression-db";
import { verifyUnsubscribeToken, type UnsubscribeSubject } from "@/lib/unsubscribe-token";

// Public, unauthenticated endpoint (see middleware.ts). One-click clients POST
// List-Unsubscribe=One-Click to the HTTPS URL in the List-Unsubscribe header.
// Legacy ?lead_id=, ?lead= and ?prospect_id= links already in inboxes stay valid.

export const dynamic = "force-dynamic";

const ID = /^[A-Za-z0-9_-]{1,80}$/;

function page(title: string, body: string, status = 200) {
  const safeTitle = title.replace(/[&<>]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character] || character);
  const safeBody = body.replace(/[&<>]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character] || character);
  return new NextResponse(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safeTitle}</title></head>
<body style="font-family:Arial,sans-serif;max-width:520px;margin:60px auto;padding:0 20px;color:#333;text-align:center;">
<h1 style="font-size:22px;">${safeTitle}</h1>
<p style="line-height:1.6;color:#555;">${safeBody}</p>
<p style="color:#999;font-size:12px;margin-top:40px;">Full Stack Services LLC</p>
</body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

async function readTarget(req: NextRequest): Promise<UnsubscribeSubject | null> {
  let token = req.nextUrl.searchParams.get("token");
  if (!token && req.method === "POST") {
    const text = await req.text().catch(() => "");
    token = new URLSearchParams(text).get("token");
  }
  if (token) return verifyUnsubscribeToken(token);
  const prospectId = req.nextUrl.searchParams.get("prospect_id");
  if (prospectId) return ID.test(prospectId) ? { kind: "prospect", id: prospectId } : null;
  const leadId = req.nextUrl.searchParams.get("lead_id") || req.nextUrl.searchParams.get("lead");
  if (leadId) return ID.test(leadId) ? { kind: "lead", id: leadId } : null;
  return null;
}

async function handle(req: NextRequest) {
  const target = await readTarget(req);
  if (!target) return page("Invalid link", "This unsubscribe link is missing or has been altered.", 400);
  const result = await applyUnsubscribe(target);
  if (!result.ok) {
    console.error("Unsubscribe failed:", result.error);
    return page(
      "Something went wrong",
      "We could not record your request. Please reply to the email with STOP and we will remove you by hand.",
      500
    );
  }
  return page("You've been unsubscribed", "You will no longer receive emails from us. Thank you.");
}

export async function GET(req: NextRequest) {
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}
