const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(file, imports = {}) {
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      require: (name) => {
        if (name === "node:crypto" || name === "crypto") return require("node:crypto");
        if (name in imports) return imports[name];
        throw new Error("Unexpected import: " + name);
      },
      URL, URLSearchParams, Date, Map, Set, TextEncoder, TextDecoder, Buffer,
      crypto: require("node:crypto").webcrypto,
      atob, btoa, console, process, setTimeout,
    }
  );
  return exports;
}

(async () => {
const original = {
  APP_USERNAME: process.env.APP_USERNAME,
  APP_PASSWORD: process.env.APP_PASSWORD,
  SESSION_SECRET: process.env.SESSION_SECRET,
  UNSUBSCRIBE_SECRET: process.env.UNSUBSCRIBE_SECRET,
  CRM_GATEWAY_USERNAME: process.env.CRM_GATEWAY_USERNAME,
  CRM_GATEWAY_PASSWORD: process.env.CRM_GATEWAY_PASSWORD,
  OUTREACH_DAILY_CAP: process.env.OUTREACH_DAILY_CAP,
  OUTREACH_WARMUP_START: process.env.OUTREACH_WARMUP_START,
  OUTREACH_WARMUP_INITIAL: process.env.OUTREACH_WARMUP_INITIAL,
  OUTREACH_WARMUP_DAILY_INCREMENT: process.env.OUTREACH_WARMUP_DAILY_INCREMENT,
  OUTREACH_FROM_EMAIL: process.env.OUTREACH_FROM_EMAIL,
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
};
process.env.APP_USERNAME = "peter";
process.env.APP_PASSWORD = "seed-password-value";
process.env.SESSION_SECRET = "test-session-signing-secret";
process.env.UNSUBSCRIBE_SECRET = "test-unsubscribe-signing-secret";
delete process.env.CRM_GATEWAY_USERNAME;
delete process.env.CRM_GATEWAY_PASSWORD;
delete process.env.OUTREACH_WARMUP_START;
delete process.env.OUTREACH_FROM_EMAIL;
process.env.NEXT_PUBLIC_APP_URL = "https://www.fullstackservicesllc.net";

const passwords = load("lib/passwords.ts");
const stored = passwords.hashPassword("correct-horse-battery");
assert.equal(passwords.verifyPassword("correct-horse-battery", stored), true);
assert.equal(passwords.verifyPassword("wrong-password-value", stored), false);
assert.equal(passwords.verifyPassword("correct-horse-battery", "not-a-hash"), false);

const session = load("lib/session.ts");
const legacy = await session.createSessionToken("peter");
assert.equal((await session.readSession(legacy))?.role, "admin");
assert.equal(await session.verifySessionToken(legacy + "x"), false);
const operator = await session.createSessionToken({ id: "11111111-1111-4111-8111-111111111111", username: "alex", role: "operator" });
const operatorSession = await session.readSession(operator);
assert.equal(operatorSession.username, "alex");
assert.equal(operatorSession.role, "operator");
assert.equal(session.matchesSeedBasic("peter", "seed-password-value"), true);
assert.equal(session.matchesSeedBasic("alex", "seed-password-value"), false);
assert.equal(session.matchesSeedBasic("peter", "nope"), false);

const NextResponse = class {
  constructor(body, options = {}) { this.body = body; this.status = options.status || 200; this.headers = options.headers || {}; }
  static next() { return { status: 200, cookies: { set() {} } }; }
  static json(body, options = {}) {
    const response = new NextResponse(body, options);
    response.cookies = { set(cookie) { response.cookie = cookie; } };
    return response;
  }
};
const middleware = load("middleware.ts", { "next/server": { NextResponse }, "@/lib/session": session });
const requestFor = (path, cookie, authorization) => ({
  method: "GET",
  nextUrl: { pathname: path, origin: "https://crm.example", searchParams: new URLSearchParams() },
  cookies: { get: (name) => name === session.SESSION_COOKIE && cookie ? { value: cookie } : undefined },
  headers: { get: (name) => name === "authorization" ? authorization : null },
});
assert.equal((await middleware.middleware(requestFor("/crm"))).status, 401);
assert.equal((await middleware.middleware(requestFor("/crm", operator))).status, 200);
assert.equal((await middleware.middleware(requestFor("/api/crm/stats", null, "Basic " + btoa("peter:seed-password-value")))).status, 200);
assert.equal((await middleware.middleware(requestFor("/hq", null, "Basic " + btoa("alex:seed-password-value")))).status, 401);

const users = {
  async authenticateUser(username, password) {
    if (username === "alex" && password === "a-real-password") {
      return { id: "11111111-1111-4111-8111-111111111111", username: "alex", role: "operator" };
    }
    return null;
  },
  async ensureSeedAdmin(username) { return { id: "seed-" + username }; },
};
const login = load("app/api/auth/login/route.ts", {
  "next/server": { NextResponse },
  "@/lib/session": session,
  "@/lib/users": users,
});
const loginRequest = (username, password) => ({
  headers: { get: () => "127.0.0.1" },
  json: async () => ({ username, password }),
});
const seedLogin = await login.POST(loginRequest("peter", "seed-password-value"));
assert.equal(seedLogin.status || 200, 200);
assert.equal(seedLogin.body.success, true);
assert.equal((await session.readSession(seedLogin.cookie.value)).username, "peter");
assert.equal((await session.readSession(seedLogin.cookie.value)).role, "admin");
const operatorLogin = await login.POST(loginRequest("alex", "a-real-password"));
assert.equal((await session.readSession(operatorLogin.cookie.value)).role, "operator");
const rejected = await login.POST(loginRequest("alex", "wrong-password"));
assert.equal(rejected.status, 401);

const policy = load("lib/mail-policy.ts");
process.env.OUTREACH_DAILY_CAP = "20";
process.env.OUTREACH_WARMUP_START = "2026-12-01";
process.env.OUTREACH_WARMUP_INITIAL = "5";
process.env.OUTREACH_WARMUP_DAILY_INCREMENT = "2";
assert.equal(policy.outreachDailyCap(new Date("2026-12-01T12:00:00-07:00")), 5);
assert.equal(policy.outreachDailyCap(new Date("2026-12-04T12:00:00-07:00")), 11);
assert.equal(policy.outreachDailyCap(new Date("2027-01-15T12:00:00-07:00")), 20);
process.env.OUTREACH_FROM_EMAIL = "hello@outreach.example";
assert.equal(policy.outreachFrom(), "hello@outreach.example");
assert.equal(policy.transactionalFrom(), "peter@fullstackservicesllc.net");
assert.equal(policy.isColdMessageType("email_2"), true);
assert.equal(policy.isColdMessageType("booking_link"), false);
const plain = policy.textPart("<p>Hello</p><p>There</p>", "<p>html</p>");
assert.match(plain, /Hello/);
assert.equal(plain.startsWith("<"), false);

const tokens = load("lib/unsubscribe-token.ts");
assert.equal(tokens.crmDirectOrigin(), "https://fullstack-crm-nine.vercel.app");
const token = tokens.signUnsubscribeToken({ kind: "lead", id: "11111111-1111-4111-8111-111111111111", email: "Person@Example.com" });
const subject = tokens.verifyUnsubscribeToken(token);
assert.equal(subject.kind, "lead");
assert.equal(subject.email, "person@example.com");
assert.equal(tokens.verifyUnsubscribeToken(token + "x"), null);
const link = tokens.unsubscribeLink({ kind: "prospect", id: "22222222-2222-4222-8222-222222222222", email: "a@b.com" });
assert.match(link, /^https:\/\/fullstack-crm-nine\.vercel\.app\/api\/email\/unsubscribe\?token=/);
const headers = policy.listUnsubscribeHeaders(`<a href="${link}">Unsubscribe</a>`);
assert.equal(headers["List-Unsubscribe"], `<${link}>`);
assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");

const suppression = load("lib/email-suppression.ts");
const leads = [
  { id: "lead-a", email: "Person@Example.com", status: "Email 1 Sent", opt_out: false },
  { id: "lead-b", email: "person@example.com", status: "Ready for Outreach", opt_out: false },
];
const prospects = [{ id: "prospect-a", email: "person@example.com", stage: "Contacted", opt_out: false }];
const memory = { remembered: null, cancelledMail: null, leadWork: [], prospectWork: [] };
const io = {
  async leadById(id) { return leads.find((lead) => lead.id === id) || null; },
  async prospectById(id) { return prospects.find((prospect) => prospect.id === id) || null; },
  async leadsByEmail(email) { return leads.filter((lead) => lead.email.toLowerCase() === email); },
  async prospectsByEmail(email) { return prospects.filter((prospect) => prospect.email === email); },
  async suppressLead(lead) { lead.opt_out = true; lead.status = "Do Not Contact"; },
  async suppressProspect(prospect) { prospect.opt_out = true; prospect.stage = "Do not contact"; },
  async remember(email) { memory.remembered = email; },
  async cancelLeadWork(id) { memory.leadWork.push(id); },
  async cancelProspectWork(id) { memory.prospectWork.push(id); },
  async cancelQueuedMail(email) { memory.cancelledMail = email; },
};
const done = await suppression.performUnsubscribe({ kind: "lead", id: "lead-a", email: "person@example.com" }, io);
assert.equal(done.ok, true);
assert.deepEqual(done.leads.sort(), ["lead-a", "lead-b"]);
assert.deepEqual(done.prospects, ["prospect-a"]);
assert.equal(leads.every((lead) => lead.opt_out && lead.status === "Do Not Contact"), true);
assert.equal(prospects[0].opt_out, true);
assert.equal(memory.remembered, "person@example.com");
assert.equal(memory.cancelledMail, "person@example.com");
const failed = await suppression.performUnsubscribe({ kind: "lead", id: "missing", email: "other@example.com" }, {
  ...io,
  async leadsByEmail() { return []; },
  async prospectsByEmail() { return []; },
  async remember() { throw new Error("database unavailable"); },
});
assert.equal(failed.ok, false);

let applied = null;
const unsubscribe = load("app/api/email/unsubscribe/route.ts", {
  "next/server": { NextResponse },
  "@/lib/email-suppression-db": { applyUnsubscribe: async (value) => { applied = value; return { ok: true, email: value.email || null, leads: [], prospects: [] }; } },
  "@/lib/unsubscribe-token": tokens,
});
const unsubscribeRequest = (url, method = "GET", body = "") => ({
  method,
  nextUrl: new URL(url),
  text: async () => body,
});
const missing = await unsubscribe.GET(unsubscribeRequest("https://crm.example/api/email/unsubscribe"));
assert.equal(missing.status, 400);
const bad = await unsubscribe.GET(unsubscribeRequest("https://crm.example/api/email/unsubscribe?token=nope.nope"));
assert.equal(bad.status, 400);
const legacyLink = await unsubscribe.GET(unsubscribeRequest("https://crm.example/api/email/unsubscribe?lead_id=lead-a"));
assert.equal(legacyLink.status, 200);
assert.match(String(legacyLink.body), /unsubscribed/i);
assert.equal(applied.kind, "lead");
assert.equal(applied.id, "lead-a");
const oneClick = await unsubscribe.POST(unsubscribeRequest(`https://crm.example/api/email/unsubscribe?token=${encodeURIComponent(token)}`, "POST", "List-Unsubscribe=One-Click"));
assert.equal(oneClick.status, 200);
assert.equal(applied.email, "person@example.com");
const broken = load("app/api/email/unsubscribe/route.ts", {
  "next/server": { NextResponse },
  "@/lib/email-suppression-db": { applyUnsubscribe: async () => ({ ok: false, error: "database unavailable" }) },
  "@/lib/unsubscribe-token": tokens,
});
const retry = await broken.GET(unsubscribeRequest(`https://crm.example/api/email/unsubscribe?token=${encodeURIComponent(token)}`));
assert.equal(retry.status, 500);
assert.doesNotMatch(String(retry.body), /database unavailable/);
assert.match(String(retry.body), /Something went wrong/);

for (const [key, value] of Object.entries(original)) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
console.log("PASS seed login, per-user sessions, gateway basic auth, signed unsubscribe, suppression across records, warmup cap");
})().catch((error) => { console.error(error); process.exitCode = 1; });
