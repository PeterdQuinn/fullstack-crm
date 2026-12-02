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

const { cleanReplyContent, hasSubstantiveReplyContent } = await import(`file://${path.join(out, "reply-content.js")}`);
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
    name: "quoted pitch does not become reply content",
    input: "Could you send the details?\n\nOn Tue, owner@example.com wrote:\nInterested in our services?",
    expected: true,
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
  if (actual === test.expected) console.log(`PASS ${test.name}`);
  else { failures++; console.error(`FAIL ${test.name}: got ${actual}; cleaned=${JSON.stringify(cleanReplyContent(test.input))}`); }
}

if (cleanReplyContent(cases[0].input) !== "Reply") failures++;
fs.rmSync(out, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
