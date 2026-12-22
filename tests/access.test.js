// Run: node tests/access.test.js
//
// Guards the access boundary. Under RAG the boundary moved from "what is pasted
// into the prompt" to "which stores are searched", so that is what this checks:
// a student request must never carry the staff store.
import assert from "node:assert/strict";
// Imports .ts directly: Node strips the types, so the tests run the same
// modules the server does with no build step and no test runner.
import { buildSystemPrompt, isSubject, SUBJECT_NAMES } from "../lib/data.ts";
import { storeLabel, SCOPES } from "../lib/stores.ts";
import { verifyRole, verifyPasscode, isStaffEmail, staffEmailFromToken, verifyGoogleToken } from "../lib/auth.ts";
import { ownsDocument, isAllowedType } from "../lib/files.ts";
import { SQL, dbEnabled } from "../lib/db.ts";
import { clientIp } from "../lib/limit.ts";

// ── Subject validation ────────────────────────────────────────────────
// "__proto__" resolves to Object.prototype on a plain lookup, which is truthy
// and once crashed the handler. Own-property checks only.
for (const bad of ["__proto__", "constructor", "toString", "../../etc/passwd", "", null, undefined, 7, {}]) {
  assert.equal(isSubject(bad), false, `isSubject accepted ${String(bad)}`);
  assert.equal(buildSystemPrompt("student", bad, true), null, `buildSystemPrompt accepted ${String(bad)}`);
}
for (const id of Object.keys(SUBJECT_NAMES)) {
  assert.ok(isSubject(id), `isSubject rejected real subject ${id}`);
  assert.ok(buildSystemPrompt("student", id, true).includes(SUBJECT_NAMES[id]));
}

// ── Store scoping is the access boundary ──────────────────────────────
// storesForRole hits the network, so the pure part is tested here: the labels
// must be distinct, and the staff label must never equal the shared one.
for (const id of Object.keys(SUBJECT_NAMES)) {
  const shared = storeLabel(id, SCOPES.SHARED);
  const staff = storeLabel(id, SCOPES.STAFF);
  assert.notEqual(shared, staff, `${id}: shared and staff labels collide`);
  assert.ok(shared.endsWith("--shared"));
  assert.ok(staff.endsWith("--staff"));
}
// Subjects must not collide with each other either, or one subject's staff
// documents would be searched for another subject's students.
const labels = Object.keys(SUBJECT_NAMES).flatMap((id) => [storeLabel(id, SCOPES.SHARED), storeLabel(id, SCOPES.STAFF)]);
assert.equal(new Set(labels).size, labels.length, "store labels are not unique");

// ── Prompt behaviour ──────────────────────────────────────────────────
const student = buildSystemPrompt("student", "math", true);
const teacher = buildSystemPrompt("teacher", "math", true);
assert.ok(!student.includes("STAFF ACCESS"), "student prompt claims staff access");
assert.ok(teacher.includes("STAFF ACCESS"), "teacher prompt is missing staff access");

// Anything that isn't exactly "teacher" is a student, no truthy-string bypass.
for (const role of ["Teacher", "TEACHER", "admin", "", null, undefined, true]) {
  assert.equal(buildSystemPrompt(role, "math", true), student, `role ${String(role)} was not treated as student`);
}

// With no documents, the assistant must refuse to invent course facts rather
// than fall back on anything plausible.
const empty = buildSystemPrompt("student", "chemistry", false);
assert.ok(/do not invent/i.test(empty), "empty-store prompt does not forbid inventing");
assert.ok(/not been uploaded/i.test(empty), "empty-store prompt does not explain why");

// No course content should be hardcoded in the prompt layer any more; it all
// arrives through retrieval. These strings were the old hardcoded values.
for (const leaked of ["74", "Predicted weak area", "SOH-CAH-TOA", "Mar 5"]) {
  assert.ok(!student.includes(leaked), `course content is still hardcoded: ${leaked}`);
  assert.ok(!teacher.includes(leaked), `course content is still hardcoded: ${leaked}`);
}

// ── Passcode check ───────────────────────────────────────────
// Only the exact passcode is staff. A near miss or a truthy non-string is not.
process.env.TEACHER_PASSCODE = "teacher_3106";
assert.equal(verifyPasscode("teacher_3106"), true);
for (const bad of ["tacher_3106", "teacher_3106 ", "Teacher_3106", "", "x", null, undefined, true, ["teacher_3106"]]) {
  assert.equal(verifyPasscode(bad), false, `verifyPasscode granted staff to ${String(bad)}`);
}
// An unset passcode closes teacher mode rather than opening it to everyone.
delete process.env.TEACHER_PASSCODE;
for (const any of ["teacher_3106", "", undefined]) assert.equal(verifyPasscode(any), false);

// ── Staff allowlist ──────────────────────────────────────────
// An allowlist's dangerous failure is defaulting to "allow" when unconfigured.
for (const unset of ["", "   ", undefined, null, ","]) {
  assert.equal(isStaffEmail("abu@middletown.edu", unset), false, `empty STAFF_EMAILS (${JSON.stringify(unset)}) admitted staff`);
}
const LIST = "Abu@Middletown.edu, head@middletown.edu";
assert.equal(isStaffEmail("abu@middletown.edu", LIST), true);
assert.equal(isStaffEmail("  ABU@MIDDLETOWN.EDU ", LIST), true, "case or padding should not matter");
for (const bad of [
  "abu@middletown.edu.attacker.com", // suffix
  "x-abu@middletown.edu",            // prefix
  "abu@gmail.com",                   // right name, wrong domain
  "student@middletown.edu",          // same school, not on the list
  "middletown.edu", "", "abu", null, undefined, 42, ["abu@middletown.edu"],
]) {
  assert.equal(isStaffEmail(bad, LIST), false, `allowlist admitted ${String(bad)}`);
}

// ── Google ID token ──────────────────────────────────────────
// Verification itself is Google's job; what this file must get right is which
// verified tokens it then accepts. fetch is stubbed so these run offline.
process.env.STAFF_EMAILS = LIST;
const realFetch = globalThis.fetch;
const stubTokenInfo = (claims, ok = true) => {
  globalThis.fetch = async () => ({ ok, json: async () => claims });
};
const GOOD = {
  aud: "client-123.apps.googleusercontent.com",
  iss: "https://accounts.google.com",
  sub: "110000000000000000001",
  name: "A. Abu",
  email: "abu@middletown.edu",
  email_verified: "true",
  exp: String(Math.floor(Date.now() / 1000) + 3600),
};
const TOKEN = "t".repeat(64);

// With no client id configured there is no audience to pin a token to, so a
// token cannot be accepted at all, and no request is even made.
delete process.env.GOOGLE_CLIENT_ID;
globalThis.fetch = async () => { throw new Error("must not call tokeninfo without a client id"); };
assert.equal(await staffEmailFromToken(TOKEN), null);

process.env.GOOGLE_CLIENT_ID = GOOD.aud;
stubTokenInfo(GOOD);
assert.equal(await staffEmailFromToken(TOKEN), GOOD.email, "a verified staff token was refused");

// Each of these is a token Google would happily call valid.
const refusals = {
  "issued to another application": { ...GOOD, aud: "someone-else.apps.googleusercontent.com" },
  "issued by another provider": { ...GOOD, iss: "https://accounts.evil.example" },
  "unverified email": { ...GOOD, email_verified: "false" },
  "email not on the staff list": { ...GOOD, email: "student@middletown.edu" },
  "no email at all": { ...GOOD, email: undefined },
  // sub is the account id saved conversations are keyed on. Without one there
  // is no stable owner, so the token is no use for identity either.
  "no subject id": { ...GOOD, sub: undefined },
};
for (const [why, claims] of Object.entries(refusals)) {
  stubTokenInfo(claims);
  assert.equal(await staffEmailFromToken(`${why}-${TOKEN}`), null, `accepted a token ${why}`);
}
// Google rejecting the token outright, and shapes not worth a round trip.
stubTokenInfo(GOOD, false);
assert.equal(await staffEmailFromToken(`rejected-${TOKEN}`), null);
globalThis.fetch = async () => { throw new Error("must not call tokeninfo for an implausible token"); };
for (const bad of ["", "short", null, undefined, 1, "x".repeat(5000)]) {
  assert.equal(await staffEmailFromToken(bad), null, `called out for ${String(bad).slice(0, 12)}`);
}

// Identity is separate from permission: a verified student token must still
// resolve to a person, so their saved conversations have an owner.
stubTokenInfo({ ...GOOD, sub: "220000000000000000002", email: "student@middletown.edu", name: "Sam" });
const who = await verifyGoogleToken(`student-${TOKEN}`);
assert.deepEqual(who, { sub: "220000000000000000002", email: "student@middletown.edu", name: "Sam" });
assert.equal(isStaffEmail(who.email), false, "a student identity must not be staff");

// ── The role for a whole request ─────────────────────────────
process.env.TEACHER_PASSCODE = "teacher_3106";
// A real Request, not a stub object: verifyRole now reads a Headers, and a
// plain object that merely looks like one would let a signature change through.
const req = (headers) => new Request("https://example.test/api/chat", { headers });
stubTokenInfo(GOOD);
assert.equal(await verifyRole(req({}), "teacher_3106"), "teacher", "body passcode");
assert.equal(await verifyRole(req({ "x-teacher-passcode": "teacher_3106" })), "teacher", "header passcode");
assert.equal(await verifyRole(req({ "x-google-id-token": TOKEN })), "teacher", "staff Google token");
assert.equal(await verifyRole(req({}), "wrong"), "student", "wrong passcode and no token");
assert.equal(await verifyRole(req({})), "student", "no credentials at all");
// A rejected token must not fall back to some other claim of staffhood.
stubTokenInfo({ ...GOOD, email: "student@middletown.edu" });
assert.equal(await verifyRole(req({ "x-google-id-token": `nonstaff-${TOKEN}` })), "student");

globalThis.fetch = realFetch;
delete process.env.TEACHER_PASSCODE;
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.STAFF_EMAILS;

// The model must know what day it is, or a past deadline reads as upcoming.
const dated = buildSystemPrompt("student", "math", true);
assert.ok(dated.includes(String(new Date().getFullYear())), "prompt does not carry today's date");

// ── Delete scope ─────────────────────────────
// A delete is only honoured for a name inside the subject's own store.
const store = "fileSearchStores/mathshared-abc123";
assert.equal(ownsDocument(store, `${store}/documents/d1`), true);
for (const bad of [
  "fileSearchStores/physicsshared-xyz/documents/d1", // another subject
  `${store}/documents/../../physicsshared-xyz/documents/d1`, // traversal
  `${store}/d1`, // right store, wrong collection
  `x${store}/documents/d1`, // prefix smuggling
  "",
]) {
  assert.equal(ownsDocument(store, bad), false, `delete allowed outside the store: ${bad}`);
}
// No store for this subject means nothing to delete, not "delete anything".
assert.equal(ownsDocument(null, `${store}/documents/d1`), false);

// ── Upload types ────────────────────────────
assert.equal(isAllowedType("application/pdf"), true);
// Inherited keys are truthy on a plain object, so these must be checked too.
for (const bad of ["constructor", "toString", "__proto__", "application/x-sh", "", undefined]) {
  assert.equal(isAllowedType(bad), false, `upload allowed type: ${String(bad)}`);
}

// ── Saved conversations stay with their owner ────────────────
// A conversation id comes from the browser. Any statement that reaches a
// conversation or its messages must therefore constrain user_id as well, or a
// student reads someone else's chat by guessing a number. This asserts the
// shape of every statement rather than the behaviour of one, because the bug
// it guards against is a NEW query added later without the scope.
const ownerless = {
  // Keyed on google_sub, which is the owner, so there is no user_id to scope by.
  upsertUser: "creates the account itself",
  // Only ever receives a conversation id minted inside the same transaction,
  // after touchConversation or newConversation proved the ownership.
  addMessage: "id is produced in-transaction, never supplied by the client",
};
for (const [name, sql] of Object.entries(SQL)) {
  if (ownerless[name]) {
    assert.ok(!/\buser_id\b/.test(sql) || name === "upsertUser", `${name} is listed as ownerless but mentions user_id`);
    continue;
  }
  assert.match(sql, /\buser_id\b/, `${name} can reach a conversation without checking who owns it`);
}
// The messages read is the dangerous one: it takes a client-supplied id, so it
// must reach user_id through a join rather than trusting the id alone.
assert.match(SQL.messages, /join conversations/i, "messages are read without joining their conversation");
assert.match(SQL.messages, /c\.user_id = \$1/, "messages are read without an owner check");
assert.match(SQL.touchConversation, /user_id = \$1/, "a conversation is updated without an owner check");
assert.match(SQL.deleteConversation, /user_id = \$1/, "a conversation is deleted without an owner check");

// No DATABASE_URL must mean "history is off", never a crash on first request.
delete process.env.DATABASE_URL;
assert.equal(dbEnabled(), false);
process.env.DATABASE_URL = "postgres://user:pw@example.invalid/db";
assert.equal(dbEnabled(), true);
delete process.env.DATABASE_URL;

console.log("ok: staff stores are never in a student's scope, no course data is hardcoded, staff access needs the exact passcode or a Google token for a listed email, deletes stay inside the subject's store, only listed file types upload, no saved conversation is readable without its owner, and a forged x-forwarded-for cannot buy a fresh rate limit");

// ── Who a request is rate-limited as ─────────────────────────
// x-forwarded-for is appended to by each proxy, so its LEFTMOST entry is
// whatever the caller typed. Counting against that means a script can rotate a
// header value and never hit the limit, which on /api/chat is the only thing
// standing between a stranger and the Gemini bill.
{
  const ipFor = (headers, env = {}) => {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      return clientIp(new Request("https://example.test/api/chat", { headers }));
    } finally {
      for (const k of Object.keys(env)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  };

  // One proxy: the entry it appended is the address it actually saw.
  assert.equal(ipFor({ "x-forwarded-for": "9.9.9.9" }), "9.9.9.9");
  assert.equal(
    ipFor({ "x-forwarded-for": "1.1.1.1, 9.9.9.9" }),
    "9.9.9.9",
    "a spoofed leading entry must not become the rate-limit key"
  );
  // CloudFront in front of a load balancer: the client is one further back.
  assert.equal(ipFor({ "x-forwarded-for": "9.9.9.9, 70.0.0.1" }, { TRUSTED_PROXY_HOPS: "2" }), "9.9.9.9");
  // A hop count larger than the chain falls back to the start rather than
  // reading off the end and returning undefined.
  assert.equal(ipFor({ "x-forwarded-for": "9.9.9.9" }, { TRUSTED_PROXY_HOPS: "5" }), "9.9.9.9");
  assert.equal(ipFor({ "x-forwarded-for": "9.9.9.9, 7.7.7.7" }, { TRUSTED_PROXY_HOPS: "nonsense" }), "7.7.7.7");

  // x-real-ip is only trusted where the platform sets it. A load balancer
  // passes a client's own x-real-ip straight through.
  assert.equal(ipFor({ "x-real-ip": "5.5.5.5", "x-forwarded-for": "9.9.9.9" }), "9.9.9.9", "x-real-ip off Vercel");
  assert.equal(ipFor({ "x-real-ip": "5.5.5.5", "x-forwarded-for": "9.9.9.9" }, { VERCEL: "1" }), "5.5.5.5");

  // No headers at all: one shared bucket, which limits rather than exempts.
  assert.equal(ipFor({}), "unknown");
  assert.equal(ipFor({ "x-forwarded-for": " , " }), "unknown");
}
