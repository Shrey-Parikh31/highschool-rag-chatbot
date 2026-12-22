// Score worksheet question extraction against the labelled sheets.
//
//   node scripts/worksheet-eval.mjs --remote https://your-app.vercel.app
//   node scripts/worksheet-eval.mjs --local
//   node scripts/worksheet-eval.mjs --self-test     scoring logic only, free
//
// Reads every tests/worksheets/<name>.expected.json with its PDF beside it,
// sends the PDF to /api/worksheet, and compares.
//
// Matching is deliberately not string equality. The model is asked for the
// question "as printed", and a trailing full stop or a collapsed line break is
// not a wrong answer, so a question counts as found when it shares most of its
// words with an extracted one. The comparison runs in BOTH directions: asking
// only "are the expected words present" lets "Define diffusion" match "Define
// osmosis, and state how it differs from diffusion", which contains every word
// of it and is a different question. Marks are compared exactly, because a
// number read off the page either is right or is not.
//
// Reported separately from precision: each sheet lists the specific traps it
// sets, the instruction line, the worked example, the section heading, the
// teacher's name. "Precision 0.82" says something went wrong; "returned the
// worked example as question 1" says what.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDotEnv } from "./dotenv.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
Object.assign(process.env, readDotEnv(path.join(ROOT, ".env")));
const DIR = path.join(ROOT, "tests/worksheets");

const args = process.argv.slice(2);
const takeFlag = (name) => {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const remote = takeFlag("--remote");
const selfTest = args.includes("--self-test");
const local = args.includes("--local");

// ── Scoring, pure and offline ─────────────────────────────────────────────

const words = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/**
 * How alike two questions are, 0 to 1: the harmonic mean of "how much of the
 * expected text is present" and "how much of the returned text was wanted".
 * Both directions, so neither a fragment nor a padded restatement scores high.
 */
export function similarity(expected, got) {
  const want = words(expected);
  const have = words(got);
  if (!want.length || !have.length) return 0;
  const haveSet = new Set(have);
  const shared = want.filter((w) => haveSet.has(w)).length;
  if (!shared) return 0;
  const covered = shared / want.length;
  const relevant = shared / have.length;
  return (2 * covered * relevant) / (covered + relevant);
}

const THRESHOLD = 0.7;

/**
 * Pair expected questions with extracted ones, best match first so a short
 * question cannot steal the match belonging to a longer, more specific one.
 */
export function matchQuestions(expected, got) {
  const pairs = [];
  for (let e = 0; e < expected.length; e += 1) {
    for (let g = 0; g < got.length; g += 1) {
      const score = similarity(expected[e].text, got[g].text);
      if (score >= THRESHOLD) pairs.push({ e, g, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);

  const takenE = new Set();
  const takenG = new Set();
  const matched = [];
  for (const p of pairs) {
    if (takenE.has(p.e) || takenG.has(p.g)) continue;
    takenE.add(p.e);
    takenG.add(p.g);
    matched.push(p);
  }
  return {
    matched,
    missed: expected.filter((_, i) => !takenE.has(i)),
    spurious: got.filter((_, i) => !takenG.has(i)),
  };
}

if (selfTest) {
  const assert = (await import("node:assert/strict")).default;
  assert.equal(similarity("Define diffusion.", "Define diffusion"), 1, "punctuation should not matter");
  assert.equal(similarity("Define diffusion.", "define  DIFFUSION!"), 1, "case and spacing should not matter");
  assert.ok(similarity("Factorise x2 + 7x + 12.", "Factorise x2 + 7x + 12") >= THRESHOLD);
  // A little padding is still the same question.
  assert.ok(similarity("Factorise x2 + 7x + 12.", "Factorise the expression x2 + 7x + 12") >= THRESHOLD);
  assert.ok(similarity("Define diffusion.", "Define osmosis.") < THRESHOLD, "a different question must not match");
  // The asymmetry trap: every word of the first appears in the second.
  assert.ok(
    similarity("Define diffusion.", "Define osmosis, and state how it differs from diffusion.") < THRESHOLD,
    "a short question must not match a longer one that merely contains its words"
  );
  assert.equal(similarity("", "anything"), 0);
  assert.equal(similarity("anything", ""), 0);

  // The greedy pass must not let a short question consume a longer question's
  // match: "Define osmosis, and state how it differs from diffusion" contains
  // every word of "Define diffusion", so order matters.
  const exp = [{ text: "Define diffusion." }, { text: "Define osmosis, and state how it differs from diffusion." }];
  const got = [{ text: "Define osmosis, and state how it differs from diffusion." }, { text: "Define diffusion." }];
  const r = matchQuestions(exp, got);
  assert.equal(r.matched.length, 2, "both questions should pair up");
  assert.equal(r.missed.length, 0);
  assert.equal(r.spurious.length, 0);
  for (const m of r.matched) assert.equal(exp[m.e].text, got[m.g].text, "paired with the wrong question");

  // A missing question is a miss, an invented one is spurious.
  const r2 = matchQuestions([{ text: "Define diffusion." }], [{ text: "Show your working." }]);
  assert.equal(r2.matched.length, 0);
  assert.equal(r2.missed.length, 1);
  assert.equal(r2.spurious.length, 1);

  console.log("ok: worksheet scoring matches reworded questions, pairs greedily without theft, and separates misses from inventions");
  process.exit(0);
}

// ── The billed run ────────────────────────────────────────────────────────

const base = (local ? "http://localhost:5180" : String(remote || "")).replace(/\/$/, "");
const passcode = process.env.TEACHER_PASSCODE;
if (!base || !passcode) {
  console.error("Usage: --remote <url> (or --local), and TEACHER_PASSCODE must be in .env");
  console.error("       --self-test checks the scoring logic with no network and no cost");
  process.exit(1);
}

const sheets = readdirSync(DIR)
  .filter((f) => f.endsWith(".expected.json"))
  .map((f) => JSON.parse(readFileSync(path.join(DIR, f), "utf8")))
  .filter((s) => existsSync(path.join(DIR, s.pdf)));

if (!sheets.length) {
  console.error(`No worksheet/label pairs in ${DIR}.`);
  process.exit(1);
}

// Subject only picks the wording of the request, so one per sheet by filename.
const subjectOf = (pdf) => (pdf.startsWith("biology") ? "biology" : pdf.startsWith("math") ? "math" : "cs");

let totalExpected = 0;
let totalMatched = 0;
let totalGot = 0;
let marksRight = 0;
const problems = [];

console.log(`${base}  ${sheets.length} worksheet(s)\n`);

for (const sheet of sheets) {
  const pdf = readFileSync(path.join(DIR, sheet.pdf));
  let data;
  try {
    const res = await fetch(`${base}/api/worksheet?subjectId=${subjectOf(sheet.pdf)}`, {
      method: "POST",
      headers: { "Content-Type": "application/pdf", "x-teacher-passcode": passcode },
      body: pdf,
    });
    data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  } catch (err) {
    console.log(`  ${sheet.pdf}: FAILED, ${err.message}`);
    problems.push([sheet.pdf, [`request failed: ${err.message}`]]);
    continue;
  }

  const got = data.questions || [];
  const { matched, missed, spurious } = matchQuestions(sheet.questions, got);

  totalExpected += sheet.questions.length;
  totalGot += got.length;
  totalMatched += matched.length;

  const wrongMarks = [];
  for (const m of matched) {
    if (Number(sheet.questions[m.e].marks) === Number(got[m.g].marks)) marksRight += 1;
    else wrongMarks.push(`${sheet.questions[m.e].number || "unnumbered"}: ${got[m.g].marks} not ${sheet.questions[m.e].marks}`);
  }

  // Did it fall for a trap this sheet set on purpose?
  const sprung = [];
  for (const trap of sheet.mustNotInclude || []) {
    // A trap is a short phrase, so look for it inside what came back
    // rather than demanding the whole item look like it.
    const hit = got.find((q) => similarity(trap.text, q.text) >= THRESHOLD || words(q.text).join(" ").includes(words(trap.text).join(" ")));
    if (hit) sprung.push(`returned ${trap.trap}: "${hit.text.slice(0, 60)}"`);
  }

  const detail = [];
  for (const m of missed) detail.push(`missed ${m.number || "unnumbered"}: "${m.text.slice(0, 55)}"`);
  for (const s of spurious) detail.push(`invented: "${s.text.slice(0, 55)}"`);
  detail.push(...sprung);
  if (wrongMarks.length) detail.push(`marks wrong, ${wrongMarks.join("; ")}`);

  const verdict = detail.length === 0 ? "ok  " : "FAIL";
  console.log(`  ${verdict}  ${sheet.pdf.padEnd(30)} ${matched.length}/${sheet.questions.length} found, ${got.length} returned, ${data.pages}p`);
  if (detail.length) problems.push([sheet.pdf, detail]);
}

for (const [name, detail] of problems) {
  console.log(`\n── ${name} ──`);
  for (const d of detail) console.log(`  ${d}`);
}

const recall = totalExpected ? totalMatched / totalExpected : 0;
const precision = totalGot ? totalMatched / totalGot : 0;
const f1 = recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
const pct = (n) => `${(n * 100).toFixed(0)}%`;

console.log(`
recall    ${pct(recall)}   (${totalMatched} of ${totalExpected} real questions found)
precision ${pct(precision)}   (${totalMatched} of ${totalGot} returned items were real)
F1        ${pct(f1)}
marks     ${pct(totalMatched ? marksRight / totalMatched : 0)}   (correct on matched questions)

Each page is billed as an image, so this run cost roughly ${(sheets.length * 0.3).toFixed(1)} cent(s).`);
process.exit(problems.length ? 1 : 0);
