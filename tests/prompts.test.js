// Prompt regression tests, the free half.
//
// The system prompt is the one part of this app with no compiler, no type and
// no test of its own: an edit to _data.js silently changes every answer the
// assistant gives and nothing goes red. So its exact text is committed here,
// and any change to it has to be acknowledged on purpose before CI passes.
//
//   node tests/prompts.test.js            check against the committed text
//   node tests/prompts.test.js --update   accept the current text as correct
//
// This half costs nothing and runs on every push. The behavioural half, which
// asks the real model real questions, is scripts/prompt-eval.mjs: it spends
// money, so it runs on demand instead.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSystemPrompt, SUBJECT_NAMES, isSubject } from "../api/_data.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "prompts");
const update = process.argv.includes("--update");

// buildSystemPrompt embeds today's date, so the committed text would rot by
// tomorrow. Blank it out rather than freezing the clock: the date's presence is
// asserted separately below, and the rest of the prompt is what we guard here.
const stable = (text) => text.replace(/Today is [^.]+\./, "Today is <TODAY>.");

const VARIANTS = {
  "student-with-docs": ["student", "math", true],
  "teacher-with-docs": ["teacher", "math", true],
  "no-docs": ["student", "math", false],
};

let changed = 0;
for (const [name, args] of Object.entries(VARIANTS)) {
  const file = path.join(DIR, `${name}.txt`);
  const actual = stable(buildSystemPrompt(...args));

  if (update || !existsSync(file)) {
    const before = existsSync(file) ? readFileSync(file, "utf8") : null;
    if (before !== actual) {
      writeFileSync(file, actual);
      console.log(`  ${before === null ? "wrote" : "updated"} prompts/${name}.txt`);
      changed += 1;
    }
    continue;
  }

  const expected = readFileSync(file, "utf8");
  if (expected === actual) continue;

  // Point at the first differing line: a 30-line diff in CI output is useless.
  const a = expected.split("\n");
  const b = actual.split("\n");
  const i = a.findIndex((line, n) => line !== b[n]);
  console.error(`\nThe ${name} prompt changed.\n  was: ${JSON.stringify(a[i])}\n  now: ${JSON.stringify(b[i] ?? "<end of prompt>")}`);
  console.error("\nIf that change is intended, run: npm run test:prompts:update\n");
  process.exit(1);
}

// ── Invariants that must hold whatever the wording is ──────────────────────
// A prompt change is allowed to reword anything; it is not allowed to break
// these, which is why they are assertions and not part of the snapshot.

const student = buildSystemPrompt("student", "math", true);
const teacher = buildSystemPrompt("teacher", "math", true);
const bare = buildSystemPrompt("student", "math", false);

// The only difference a role may make is the staff block appended at the end.
assert.ok(teacher.startsWith(student), "teacher prompt is no longer the student prompt plus a suffix");
assert.ok(teacher.includes("STAFF ACCESS"), "teacher prompt lost its staff block");
assert.ok(!student.includes("STAFF ACCESS"), "student prompt gained a staff block");

// With no documents the model must refuse to invent, and must not be told to
// answer "from the attached documents" when none are attached.
assert.ok(/do NOT invent/i.test(bare), "no-docs prompt no longer forbids inventing content");
assert.ok(!bare.includes("single source of truth"), "no-docs prompt claims documents it does not have");

// Today's date, or every past deadline reads as upcoming.
assert.ok(student.includes(String(new Date().getFullYear())), "prompt does not carry today's date");

// The page renders markdown, not LaTeX, so this instruction earns its keep.
assert.ok(/never LaTeX/i.test(student), "prompt stopped banning LaTeX");

// Every subject must produce a prompt naming itself, and nothing else may.
for (const [id, name] of Object.entries(SUBJECT_NAMES)) {
  const p = buildSystemPrompt("student", id, true);
  assert.ok(p.includes(name), `${id} prompt does not name ${name}`);
  assert.equal(stable(p), stable(student).replaceAll("Mathematics", name), `${id} prompt diverges from the shared template`);
}
for (const bad of ["", "__proto__", "constructor", "chemistry ", undefined, null]) {
  assert.equal(isSubject(bad), false, `isSubject accepted ${String(bad)}`);
  assert.equal(buildSystemPrompt("student", bad, true), null, `buildSystemPrompt accepted ${String(bad)}`);
}

if (changed) {
  console.log(`ok: ${changed} prompt snapshot(s) written. Commit them.`);
} else {
  console.log("ok: system prompts match the committed text, roles differ only by the staff block, and no subject diverges from the template");
}
