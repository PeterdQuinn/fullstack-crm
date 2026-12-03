import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, ".reply-content-build");
fs.rmSync(out, { recursive: true, force: true });
execFileSync("tsc", [
  "lib/reply-content.ts", "--outDir", out, "--module", "esnext", "--target", "es2022",
  "--moduleResolution", "bundler", "--skipLibCheck",
], { cwd: root, stdio: "inherit" });

const { cleanReplyContent, hasClearReplyIntent, hasSubstantiveReplyContent, isExplicitOptOutReply } = await import(`file://${path.join(out, "reply-content.js")}`);
const cases = [
  {
    name: "signature-only reply is not substantive",
    input: "Reply\n\nPeter D. Quinn\nFounder & CEO\nFULL STACK SERVICES LLC\nPhone: (480) 555-0100\nEmail: owner@example.com",
    expected: false,
  },
  {
    name: "authored request survives a business signature",
    input: "Please send me the pricing.\n\nPeter D. Quinn\nFounder & CEO\nFULL STACK SERVICES LLC\nPhone: (480) 555-0100",
    expected: true,
  },
  {
    name: "substantive reply survives a signature without a blank-line separator",
    input: "Please send me pricing.\nPeter D. Quinn\nFounder & CEO\nFULL STACK SERVICES LLC\nPhone: (480) 555-0100",
    expected: true,
    expectedClean: "Please send me pricing.",
  },
  {
    name: "inline signature tail is removed without losing the request",
    input: "Please send pricing. — Peter D. Quinn | Founder & CEO | Full Stack Services",
    expected: true,
    expectedClean: "Please send pricing.",
  },
  {
    name: "HTML reply preserves text and drops signature",
    input: "<div>Could you send pricing?</div><div>Regards,<br>Peter D. Quinn<br>Founder &amp; CEO</div>",
    expected: true,
    expectedClean: "Could you send pricing?",
  },
  {
    name: "quoted pitch does not become reply content",
    input: "Could you send the details?\n\nOn Tue, owner@example.com wrote:\nInterested in our services?",
    expected: true,
  },
  {
    name: "quoted unsubscribe is not treated as the sender's opt-out",
    input: "Thanks for the note.\n\nOn Tue, owner@example.com wrote:\n> Don't email me",
    expected: true,
    expectedClean: "Thanks for the note.",
  },
  {
    name: "mail-client placeholder is not substantive",
    input: "Sent from my iPhone",
    expected: false,
  },
  {
    name: "short direct reply remains substantive",
    input: "Yes",
    expected: true,
  },
];

let failures = 0;
for (const test of cases) {
  const actual = hasSubstantiveReplyContent(test.input);
  const cleaned = test.expectedClean === undefined || cleanReplyContent(test.input) === test.expectedClean;
  if (actual === test.expected && cleaned) console.log(`PASS ${test.name}`);
  else { failures++; console.error(`FAIL ${test.name}: got ${actual}; cleaned=${JSON.stringify(cleanReplyContent(test.input))}`); }
}

if (cleanReplyContent(cases[0].input) !== "Reply") failures++;
if (!isExplicitOptOutReply("Please don't email me again.")) failures++;
if (isExplicitOptOutReply("Thanks.\n> Please don't email me again.")) failures++;
if (hasClearReplyIntent("Could you resend the broken link?", "Interested")) failures++;
if (!hasClearReplyIntent("I am interested; let's schedule a call.", "Interested")) failures++;
if (hasClearReplyIntent("This is a question about your service.", "Interested")) failures++;
if (hasClearReplyIntent("I'm not interested in your offer.", "Interested")) failures++;
if (hasClearReplyIntent("No thanks, I don't want pricing.", "Asked Price")) failures++;
if (hasClearReplyIntent("Please do not send me more information.", "Send Info")) failures++;
if (hasClearReplyIntent("I'm not interested in a call, but send pricing.", "Asked Price")) failures++;
if (hasClearReplyIntent("This is a question about your service.", "Wrong Person")) failures++;
if (!hasClearReplyIntent("I am not the right person; contact Jordan instead.", "Wrong Person")) failures++;
if (hasClearReplyIntent("Can you clarify what you mean?", "Too Busy")) failures++;
if (!hasClearReplyIntent("We're too busy this month; follow up next month.", "Too Busy")) failures++;
fs.rmSync(out, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
