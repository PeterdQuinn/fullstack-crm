import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, verifySessionToken, verifyWorkspaceToken, WORKSPACE_COOKIE, createWorkspaceToken, SESSION_MAX_AGE, basicCredentials, matchesSeedBasic } from "@/lib/session";

// CRM UI and private APIs. A signed session cookie admits any account.
// HTTP Basic still admits the env seed (APP_USERNAME / APP_PASSWORD) and, when
// set, SEED_ADMIN_* and CRM_GATEWAY_*. The marketing site's proxy sends the
// gateway pair on every forwarded request; that pair must keep matching one of
// these. Database users sign in through /login and do not depend on Basic.
// Protected prefixes are defined in `config.matcher` below:
//   /crm, /workspace, /api/admin, /api/crm, /api/email, /api/ai
// Intentionally NOT covered here:
//   /api/cron/*     -> protected by CRON_SECRET inside each route
//   /api/webhooks/* -> protected by provider signature (e.g. Svix) inside the route

function requireAuth(): NextResponse {
  return new NextResponse("Authentication required.", {
    status: 401,
    headers: {
      "WWW-Authenticate": 'Basic realm="Full Stack CRM", charset="UTF-8"',
    },
  });
}

async function enforceWorkspace(req: NextRequest): Promise<NextResponse> {
  const { pathname } = req.nextUrl;
  if (pathname === "/api/workspace/select" || pathname.startsWith("/workspace")) return NextResponse.next();
  const workspace = await verifyWorkspaceToken(req.cookies.get(WORKSPACE_COOKIE)?.value);
  const insurancePath = (pathname.startsWith("/hq/record/") && req.nextUrl.searchParams.get("workspace") === "peter_quinn") || pathname.startsWith("/hq/peter-quinn") || pathname === "/insurance" || pathname.startsWith("/insurance/") || pathname === "/crm/insurance" || pathname.startsWith("/crm/insurance/") || pathname === "/api/crm/insurance" || pathname.startsWith("/api/crm/insurance/");
  const requiredWorkspace = insurancePath ? "producerforge" : "fss";
  if (workspace === requiredWorkspace) return NextResponse.next();

  // The URL is authoritative for the current company. Set the signed cookie
  // automatically so clicking between dashboards never strands the operator
  // on an authentication screen. Database clients remain route-specific.
  const response = NextResponse.next();
  response.cookies.set({
    name: WORKSPACE_COOKIE,
    value: await createWorkspaceToken(requiredWorkspace),
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
  return response;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Defensive: cron routes use CRON_SECRET and webhooks use signatures.
  // These are also excluded by the matcher, but guard here too.
  if (pathname.startsWith("/api/cron") || pathname.startsWith("/api/webhooks")) {
    return NextResponse.next();
  }

  // Public by design: the one-click unsubscribe link is clicked from a
  // recipient's inbox, so it cannot sit behind the CRM's Basic Auth. It is
  // safe: it only ever sets opt_out=true for a single lead id (never reads out
  // data), which is the CAN-SPAM-required behavior.
  if (pathname === "/api/email/unsubscribe") {
    return NextResponse.next();
  }

  // Reject cross-origin browser mutations on the entire private CRM surface.
  const method = req.method || "GET";
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    const origin = req.headers.get("origin");
    const basic = (req.headers.get("authorization") || "").startsWith("Basic ");
    if ((origin && origin !== req.nextUrl.origin) || (!origin && !basic)) {
      return new NextResponse("Same-origin request required.", { status: 403 });
    }
  }

  // The /login form exchanges these same credentials for a signed cookie. The
  // signature is verified here (not merely checked for presence), so this is
  // the same trust level as the Basic header below — just a nicer transport.
  const sessionValid = await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (sessionValid) {
    return enforceWorkspace(req);
  }

  const presented = basicCredentials(req.headers.get("authorization"));
  if (!presented || !matchesSeedBasic(presented.username, presented.password)) {
    return requireAuth();
  }

  return enforceWorkspace(req);
}

export const config = {
  matcher: [
    // "/" is intentionally absent: the marketing landing page is public.
    // The CRM and its private APIs below stay behind Basic Auth.
    "/hq/:path*",
    "/api/hq/:path*",
    "/home",
    "/crm",
    "/crm/:path*",
    "/insurance",
    "/insurance/:path*",
    "/workspace",
    "/workspace/:path*",
    "/api/admin/:path*",
    // Unauthenticated it would let anyone create events on the owner's calendar
    // the moment GOOGLE_REFRESH_TOKEN is configured.
    "/api/appointments",
    "/api/crm/:path*",
    "/api/email/:path*",
    "/api/ai/:path*",
    "/api/workspace/select",
  ],
};
