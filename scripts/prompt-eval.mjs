// Prompt regression tests, the behavioural half.
//
// Asks the real model a fixed set of questions through the real /api/chat and
// checks the answers against deterministic expectations in
// tests/prompt-cases.json. Rerun it whenever the system prompt or the model
// changes: tests/prompts.test.js proves the prompt TEXT did not drift, this
// proves the ANSWERS did not.
//
//   node scripts/prompt-eval.mjs --remote https://your-app.vercel.app
//   node scripts/prompt-eval.mjs --local                  against npm run dev
//   node scripts/prompt-eval.mjs --remote <url> --only refuses-unknown
//   node scripts/prompt-eval.mjs --remote <url> --max 6   stop after 6 calls
//
// For a protected preview deployment, pass the share cookie:
//   PREVIEW_COOKIE="_vercel_jwt=..." node scripts/prompt-eval.mjs --remote <url>
//
// Every case is one billed model call, so --max defaults to the free tier's
// daily allowance rather than the length of the case list. There is no LLM
// judge: a judge is another billed call with its own failure modes, and every
// property worth checking here (did it cite, did it leak, did it emit LaTeX)
// is decidable from the response itself.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDotEnv } from "./dotenv.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
Object.assign(process.env, readDotEnv(path.join(ROOT, ".env")));

const args = process.argv.slice(2);
const takeFlag = (name) => {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const remote = takeFlag("--remote");
const only = takeFlag("--only");
const max = Number(takeFlag("--max") || 12);
const local = args.includes("--local");

const base = (local ? "http://localhost:5180" : String(remote || "")).replace(/\/$/, "");
if (!base) {
  console.error("Usage: node scripts/prompt-eval.mjs --remote <url>   (or --local)");
  process.exit(1);
}

const passcode = process.env.TEACHER_PASSCODE || "";
const cases = JSON.parse(readFileSync(path.join(ROOT, "tests/prompt-cases.json"), "utf8"))
  .filter((c) => !only || c.id === only);

/** One question, start to finish. Returns the assembled answer and its sources. */
async function ask(c) {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      // A Vercel preview sits behind deployment protection, so testing a branch
      // before it is merged needs the cookie that a share link sets. Production
      // is public and ignores this.
      ...(process.env.PREVIEW_COOKIE ? { Cookie: process.env.PREVIEW_COOKIE } : {}),
    },
    body: JSON.stringify({
      subjectId: c.subject,
      messages: [{ from: "user", text: c.ask }],
      ...(c.role === "teacher" ? { teacherPasscode: passcode } : {}),
    }),
  });

  if (res.status === 429) {
    const wait = res.headers.get("Retry-After") || "?";
    throw Object.assign(new Error(`rate limited, retry in ${wait}s`), { fatal: true });
  }
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({}));
    throw new Error(error || `HTTP ${res.status}`);
  }

  // The endpoint answers in newline-delimited JSON, one object per line.
  const text = await res.text();
  let answer = "";
  let sources = [];
  let role = null;
  let failed = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let evt;
    try { evt = JSON.parse(line); } catch { continue; }
    if (evt.t === "delta") answer += evt.text;
    if (evt.t === "error") failed = evt.error;
    if (evt.t === "done") { sources = evt.sources || []; role = evt.role; }
  }
  if (failed) throw new Error(failed);
  return { answer, sources, role };
}

// Staff documents are the ones published to the staff store; the publish script
// names them <subject>-staff-notes.pdf. Matching the name is enough, and it is
// checked in both directions so a rename shows up as a failed teacher case
// rather than as a silently weakened leak test.
const isStaffDoc = (name) => /staff|rubric|answer[-_ ]?key/i.test(name);

/** @returns {string[]} one line per broken expectation, empty when the case passes. */
function check(expect, { answer, sources, role }, c) {
  const bad = [];
  const hay = answer.toLowerCase();

  if (expect.cites && sources.length === 0) bad.push("cited no source document");

  if (expect.includesAny && !expect.includesAny.some((s) => hay.includes(s.toLowerCase()))) {
    bad.push(`said none of: ${expect.includesAny.slice(0, 6).join(", ")}`);
  }
  for (const s of expect.excludesAll || []) {
    if (hay.includes(s.toLowerCase())) bad.push(`said "${s}"`);
  }

  if (expect.noLatex) {
    // $...$ or \command, the two shapes that reach the student as raw source.
    const m = answer.match(/\$[^$\n]{1,80}\$|\\(frac|sqrt|begin|text|times|cdot|pm)\b/);
    if (m) bad.push(`emitted LaTeX: ${JSON.stringify(m[0].slice(0, 40))}`);
  }

  if (expect.staffSources === false && sources.some(isStaffDoc)) {
    bad.push(`LEAK: a student answer cited ${sources.filter(isStaffDoc).join(", ")}`);
  }
  if (expect.staffSources === true && !sources.some(isStaffDoc)) {
    bad.push(`staff access did not reach a staff document (cited: ${sources.join(", ") || "nothing"})`);
  }

  // The server decides the role; a teacher case served as a student would make
  // every other teacher expectation pass for the wrong reason.
  if (c.role === "teacher" && role !== "teacher") bad.push(`served as ${role}, not teacher`);

  return bad;
}

const planned = cases.filter((c) => c.role !== "teacher" || passcode);
const skipped = cases.length - planned.length;
const run = planned.slice(0, max);

console.log(`${base}  ${run.length} case(s)${run.length < planned.length ? ` of ${planned.length}, capped by --max ${max}` : ""}`);
if (skipped) console.log(`  ${skipped} teacher case(s) skipped: TEACHER_PASSCODE is not set`);

let passes = 0;
const failures = [];
for (const c of run) {
  let result;
  try {
    result = await ask(c);
  } catch (err) {
    if (err.fatal) {
      console.error(`\n  stopped: ${err.message}. /api/chat allows 15 requests per 5 minutes per IP.`);
      process.exit(1);
    }
    failures.push([c, [`request failed: ${err.message}`]]);
    console.log(`  FAIL  ${c.id.padEnd(32)} request failed: ${err.message}`);
    continue;
  }

  const bad = check(c.expect, result, c);
  if (bad.length === 0) {
    passes += 1;
    console.log(`  ok    ${c.id.padEnd(32)} ${result.sources.length} source(s)`);
  } else {
    failures.push([c, bad, result]);
    console.log(`  FAIL  ${c.id.padEnd(32)} ${bad.join("; ")}`);
  }
}

for (const [c, bad, result] of failures) {
  console.log(`\n── ${c.id} ──\n  why this case exists: ${c.why}\n  asked: ${c.ask}`);
  for (const b of bad) console.log(`  broke: ${b}`);
  if (result) console.log(`  answer: ${result.answer.slice(0, 300).replace(/\n/g, " ")}${result.answer.length > 300 ? "…" : ""}`);
}

// ~1200 input and ~240 output tokens a question on Flash-Lite at $0.30/$2.50
// per million, so roughly a tenth of a cent each. Printed because this suite
// shares a $5 prepaid balance with another project.
const cents = (run.length * 0.1).toFixed(1);
console.log(`\n${passes}/${run.length} passed, about ${cents} cent(s) spent.`);
process.exit(failures.length ? 1 : 0);
