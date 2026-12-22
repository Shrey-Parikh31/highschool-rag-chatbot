"use client";

// Middletown High academic assistant, the whole browser side.
//
// The Gemini key lives ONLY on the server, in app/api/chat/route.ts. Nothing
// secret is imported here, because everything in this file ships to the
// browser: that is what the NEXT_PUBLIC_ prefix means, and why the Gemini key
// never carries it.
//
//   npm install && npm run dev
//
// Requires GEMINI_API_KEY in .env (see .env.example).
//
// Mounted with ssr:false from components/AppShell.tsx, so every hook here may
// touch window, document and storage in its initialiser without a guard.
import { useState, useRef, useEffect } from "react";
import Markdown from "react-markdown";
import { useAuth, SignInPage, AccountChip } from "@/components/auth";
import type { SubjectId } from "@/lib/data";
import type {
  ChatEvent,
  ChatReply,
  ConversationSummary,
  Message,
  Role,
  SavedConversation,
  StaffCredentials,
  StoredDocument,
  WorksheetResult,
} from "@/lib/types";

/** One subject tile. `full` is the name the server knows it by. */
interface Subject {
  id: SubjectId;
  name: string;
  full: string;
  icon: string;
  color: string;
}

const SUBJECTS: Subject[] = [
  { id: "math",      name: "Math",         full: "Mathematics",        icon: "📐", color: "#4F46E5" },
  { id: "physics",   name: "Physics",      full: "Physics",            icon: "🔭", color: "#0891B2" },
  { id: "chemistry", name: "Chemistry",    full: "Chemistry",          icon: "⚗️", color: "#059669" },
  { id: "biology",   name: "Biology",      full: "Biology",            icon: "🧬", color: "#16A34A" },
  { id: "english",   name: "English",      full: "English Literature", icon: "📖", color: "#E11D48" },
  { id: "history",   name: "History",      full: "History",            icon: "🏛️", color: "#B45309" },
  { id: "geography", name: "Geography",    full: "Geography",          icon: "🌍", color: "#0D9488" },
  { id: "cs",        name: "Comp Sci",     full: "Computer Science",   icon: "💻", color: "#7C3AED" },
  { id: "economics", name: "Economics",    full: "Economics",          icon: "📊", color: "#EA580C" },
  // Not the 🇫🇷 flag: Windows ships no flag emoji, so it renders as faded "FR" letters.
  { id: "french",    name: "French",       full: "French",             icon: "🥐", color: "#DB2777" },
  { id: "art",       name: "Art",          full: "Visual Arts",        icon: "🎨", color: "#A16207" },
  { id: "pe",        name: "PE",           full: "Physical Education", icon: "⚽", color: "#15803D" },
];

// Tappable openers. A blank text box is the single biggest reason a student
// closes the tab, so every chat starts with something concrete to press.
// Shrey: tune the wording here, these should sound like your actual students.
/** Named once: SUBJECTS is a literal here, but an indexed read is not provably
 *  present, and this is used as the cheap staff-check subject in three places. */
const FIRST_SUBJECT = SUBJECTS[0]!;

const STARTERS: Record<string, string[]> = {
  math:      ["What's on the next exam?", "Explain quadratics simply", "I'm stuck on trigonometry"],
  physics:   ["What's due next?", "Explain Newton's laws simply", "Help me study kinematics"],
  english:   ["What's on the reading list?", "Explain the Macbeth themes", "How do I write a thesis?"],
  chemistry: ["When's the next exam?", "Help me with moles", "What do I need for labs?"],
  biology:   ["What's due next?", "Mitosis vs meiosis?", "Explain Punnett squares"],
  history:   ["What caused World War I?", "When's the next exam?", "When's the research project due?"],
  geography: ["What's on the next exam?", "Explain plate boundaries", "How do rivers make meanders?"],
  cs:        ["When's the final project due?", "Explain binary search", "Stacks vs queues?"],
  economics: ["Explain supply and demand", "What's due next?", "Fiscal vs monetary policy?"],
  french:    ["Passé composé or imparfait?", "When's the oral presentation?", "Phrases for directions"],
  art:       ["What's due next?", "Explain complementary colors", "What was Cubism?"],
  pe:        ["What do I need for PE?", "When's the fitness plan due?", "What's in the theory test?"],
};
const DEFAULT_STARTERS = ["What's coming up next?", "What should I study first?", "Explain this like I'm new to it"];

const ANNOUNCEMENTS = [
  { tag: "Heads up", emoji: "📌", text: "Exam dates live in each subject's syllabus. Ask me and I'll read them out.",   bg: "var(--primary-soft)", border: "var(--info-border)", tagColor: "#4F46E5" },
  { tag: "New",      emoji: "✨", text: "Grade 12 study packs are up in the resource library for all subjects.",  bg: "var(--ok-bg)", border: "var(--ok-border)", tagColor: "#059669" },
  { tag: "Event",    emoji: "📅", text: "Parent-teacher conferences are booked through the school office.",        bg: "var(--event-bg)", border: "var(--event-border)", tagColor: "#EA580C" },
];

// Subject colours were chosen against a white page. On dark they read as mud,
// so they are lifted towards white rather than maintained as a second palette.
const lift = (hex: string, amount: number): string =>
  "#" + (hex.match(/\w\w/g) || []).map((h) => {
    const v = parseInt(h, 16);
    return Math.round(v + (255 - v) * amount).toString(16).padStart(2, "0");
  }).join("");

// Three choices, two themes. "system" is resolved here and written to
// <html data-theme>, so the stylesheet only ever has to know light from dark.
// index.html applies the stored choice before first paint, so there is no
// white flash on the way into a dark room.
const THEMES = [["light", "☀️", "Light"], ["dark", "🌙", "Dark"], ["system", "💻", "System"]] as const;

type ThemeChoice = "light" | "dark" | "system";

function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(() => {
    try { return (localStorage.getItem("theme") as ThemeChoice) || "system"; } catch { return "system"; }
  });
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    // Re-runs on OS changes too, which only move anything while on "system".
    const apply = () => {
      const isDark = choice === "dark" || (choice === "system" && mq.matches);
      document.documentElement.dataset.theme = isDark ? "dark" : "light";
      setDark(isDark);
    };
    apply();
    try { localStorage.setItem("theme", choice); } catch { /* private mode */ }
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [choice]);

  // A tuple, so destructuring at the call site keeps all three types.
  return [choice, setChoice, dark] as const;
}

function ThemeToggle({ choice, onChange }: { choice: ThemeChoice; onChange: (c: ThemeChoice) => void }) {
  return (
    <div className="theme-toggle" role="radiogroup" aria-label="Color theme">
      {THEMES.map(([id, icon, label]) => (
        <button
          key={id}
          role="radio"
          aria-checked={choice === id}
          aria-label={`${label} theme`}
          title={`${label} theme`}
          className={`theme-opt${choice === id ? " on" : ""}`}
          onClick={() => onChange(id)}
        >
          <span aria-hidden="true">{icon}</span>
        </button>
      ))}
    </div>
  );
}

// What the orb says when nobody has asked it anything yet. Short, concrete,
// and about this site rather than about AI.
const TIPS = [
  "Tap any subject and ask me about it. I read that class's syllabus.",
  "Try \"what's coming up?\" or \"what's due next week?\"",
  "Every answer names the file it came from, so you can check me.",
  "Light, dark or system: the theme switch is up in the top bar.",
];

/**
 * The floating helper. It greets a first-time visitor on its own, because a
 * silent circle gets ignored, and a tour nobody opens is worse than one
 * sentence that arrives by itself.
 */
function HelperOrb({ onOpen, busy, showDot }: { onOpen: () => void; busy: boolean; showDot: boolean }) {
  const [tip, setTip] = useState(-1);          // -1 = bubble hidden
  const [pinned, setPinned] = useState(false); // shown by us, not by a hover
  const [greeted, setGreeted] = useState(() => {
    try { return localStorage.getItem("orbGreeted") === "1"; } catch { return true; }
  });

  useEffect(() => {
    if (greeted) return;
    const t = setTimeout(() => { setTip(0); setPinned(true); }, 2000);
    return () => clearTimeout(t);
  }, [greeted]);

  const dismiss = () => {
    setTip(-1);
    setPinned(false);
    setGreeted(true);
    try { localStorage.setItem("orbGreeted", "1"); } catch { /* ignore */ }
  };

  return (
    <>
      {tip >= 0 && (
        <div className="orb-bubble" role="status">
          <p>{TIPS[tip]}</p>
          <div className="orb-bubble-row">
            <button onClick={() => setTip((i) => (i + 1) % TIPS.length)}>Another tip</button>
            <button onClick={dismiss}>Got it</button>
          </div>
        </div>
      )}
      <button
        className={`orb${busy ? " busy" : ""}`}
        onClick={onOpen}
        onMouseEnter={() => { if (tip < 0) setTip(0); }}
        onMouseLeave={() => { if (!pinned) setTip(-1); }}
        aria-label="Open the study assistant"
      >
        <span className="orb-ring" aria-hidden="true" />
        {showDot && <span className="orb-badge" />}
        <span className="orb-dots" aria-hidden="true"><i /><i /><i /></span>
      </button>
    </>
  );
}

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

/**
 * Staff credentials for one request. The server accepts either the shared
 * passcode or a Google token whose email is on its staff list, so send whatever
 * this session has; neither one grants anything until the server says so.
 */
const staffHeaders = (staff?: StaffCredentials): Record<string, string> => ({
  ...(staff?.passcode ? { "x-teacher-passcode": staff.passcode } : {}),
  ...(staff?.idToken ? { "x-google-id-token": staff.idToken } : {}),
});

/**
 * Ask the assistant and receive the answer as it is written.
 *
 * The server replies with newline-delimited JSON: many {"t":"delta"} lines,
 * then one {"t":"done"} carrying role, sources and model. Errors found before
 * streaming starts (bad subject, rate limit, quota) come back as an ordinary
 * JSON body with an error status instead, so both shapes are handled.
 */
async function streamFromAI(
  messages: Message[],
  subjectId: string,
  staff: StaffCredentials,
  onDelta: (text: string) => void
): Promise<ChatReply> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...staffHeaders(staff) },
    body: JSON.stringify({ subjectId, messages, teacherPasscode: staff?.passcode }),
  });
  if (!res.ok || !(res.headers.get("content-type") || "").includes("ndjson")) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `Request failed (${res.status})`);
  }

  if (!res.body) throw new Error("The answer was cut off. Please try again.");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let done: ChatReply | null = null;
  for (;;) {
    const { value, done: finished } = await reader.read();
    if (finished) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const evt = JSON.parse(line) as ChatEvent;
      if (evt.t === "delta") onDelta(evt.text);
      else if (evt.t === "error") throw new Error(evt.error);
      else if (evt.t === "done") done = evt;
    }
  }
  if (!done) throw new Error("The answer was cut off. Please try again.");
  return done;
}

/**
 * Staff-only document upload.
 *
 * The file goes up as the raw request body with metadata in the query string,
 * so the server needs no multipart parser. The staff credential rides in a
 * header and is re-verified on every request, this panel being on screen
 * grants nothing.
 */
function TeacherUpload({ staff }: { staff: StaffCredentials }) {
  const [subjectId, setSubjectId] = useState<SubjectId>(FIRST_SUBJECT.id);
  const [scope, setScope]         = useState<"shared" | "staff">("shared");
  const [busy, setBusy]           = useState(false);
  const [result, setResult]       = useState<{ ok: boolean; text: string } | null>(null);
  const [docs, setDocs]           = useState<StoredDocument[] | null>(null);   // null = loading
  const [docsError, setDocsError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Worksheet extraction is a separate job from uploading: the file is read by
  // the model and thrown away, never indexed, so it does not become something
  // the assistant will quote at students.
  const sheetRef = useRef<HTMLInputElement>(null);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheet, setSheet] = useState<WorksheetResult | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);

  const loadDocs = async (id = subjectId) => {
    setDocs(null);
    setDocsError(null);
    try {
      const res = await fetch(`/api/documents?subjectId=${encodeURIComponent(id)}`, {
        headers: staffHeaders(staff),
      });
      const data = (await res.json().catch(() => ({}))) as { documents?: StoredDocument[]; error?: string };
      if (!res.ok) throw new Error(data.error || `Could not load documents (${res.status})`);
      setDocs(data.documents ?? []);
    } catch (err) {
      setDocs([]);
      setDocsError((err as Error).message);
    }
  };

  // Reload whenever the teacher picks a different subject.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadDocs(subjectId); }, [subjectId]);

  const remove = async (doc: StoredDocument) => {
    if (!window.confirm(`Remove "${doc.displayName}"? Students will stop getting answers from it straight away.`)) return;
    const qs = new URLSearchParams({ subjectId, scope: doc.scope ?? "shared", name: doc.name });
    const res = await fetch(`/api/documents?${qs}`, { method: "DELETE", headers: staffHeaders(staff) });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) { setDocsError(data.error || `Delete failed (${res.status})`); return; }
    loadDocs();
  };

  const readWorksheet = async () => {
    const file = sheetRef.current?.files?.[0];
    if (!file || sheetBusy) return;
    setSheetBusy(true);
    setSheet(null);
    setSheetError(null);
    try {
      const res = await fetch(`/api/worksheet?subjectId=${encodeURIComponent(subjectId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/pdf", ...staffHeaders(staff) },
        body: file,
      });
      const data = (await res.json().catch(() => ({}))) as WorksheetResult & { error?: string };
      if (!res.ok) throw new Error(data.error || `Could not read the worksheet (${res.status})`);
      setSheet(data);
    } catch (err) {
      setSheetError((err as Error).message);
    } finally {
      setSheetBusy(false);
    }
  };

  const upload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const qs = new URLSearchParams({ subjectId, scope, filename: file.name });
      const res = await fetch(`/api/upload?${qs}`, {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream", ...staffHeaders(staff) },
        body: file,
      });
      const data = (await res.json().catch(() => ({}))) as
        { filename?: string; subject?: string; visibleTo?: string; error?: string };
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      setResult({ ok: true, text: `“${data.filename}” added to ${data.subject}, visible to ${data.visibleTo}.` });
      if (fileRef.current) fileRef.current.value = "";
      loadDocs();
    } catch (err) {
      setResult({ ok: false, text: (err as Error).message });
    }
    setBusy(false);
  };

  const selectStyle: React.CSSProperties = {
    padding: "10px 12px", borderRadius: 12, border: "2px solid var(--border)",
    fontSize: 15.5, fontFamily: "inherit", fontWeight: 700, background: "var(--surface)", color: "var(--text)",
  };

  return (
    <section style={{ marginTop: 36, background: "var(--surface)", border: "2px solid var(--border)", borderRadius: 20, padding: "22px 24px" }}>
      <div className="display" style={{ fontSize: 21, fontWeight: 600, marginBottom: 4 }}>📁 Upload course materials</div>
      <p style={{ fontSize: 15.5, color: "var(--muted)", fontWeight: 600, marginBottom: 18 }}>
        PDF, DOCX, TXT, MD or HTML, up to 4MB. The assistant answers only from what is uploaded here.
      </p>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 13.5, fontWeight: 800, color: "var(--label)" }}>
          SUBJECT
          <select value={subjectId} onChange={(e) => setSubjectId(e.target.value as SubjectId)} style={selectStyle}>
            {SUBJECTS.map((s) => <option key={s.id} value={s.id}>{s.icon} {s.full}</option>)}
          </select>
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 13.5, fontWeight: 800, color: "var(--label)" }}>
          WHO CAN SEE IT
          <select value={scope} onChange={(e) => setScope(e.target.value as "shared" | "staff")} style={selectStyle}>
            <option value="shared">🎒 All students</option>
            <option value="staff">🔒 Staff only</option>
          </select>
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 13.5, fontWeight: 800, color: "var(--label)" }}>
          FILE
          <input ref={fileRef} type="file" accept=".pdf,.docx,.txt,.md,.html" style={{ ...selectStyle, fontWeight: 600, maxWidth: 280 }} />
        </label>

        <button
          onClick={upload}
          disabled={busy}
          className="role-pill"
          style={{
            border: "2px solid var(--primary-strong)", background: busy ? "var(--primary-weak)" : "var(--primary-strong)",
            color: "#fff", padding: "11px 22px", fontSize: 16, alignSelf: "flex-end",
            cursor: busy ? "wait" : "pointer",
          }}
        >
          {busy ? "Processing…" : "Upload"}
        </button>
      </div>

      {busy && (
        <p style={{ marginTop: 14, fontSize: 15, color: "var(--muted)", fontWeight: 600 }}>
          Reading and indexing the document. A large PDF can take up to a minute.
        </p>
      )}
      {result && (
        <p style={{
          marginTop: 14, fontSize: 15.5, fontWeight: 700,
          color: result.ok ? "var(--ok)" : "var(--danger)",
          background: result.ok ? "var(--ok-bg)" : "var(--danger-bg)",
          border: `2px solid ${result.ok ? "var(--ok-border)" : "var(--danger-border)"}`,
          borderRadius: 12, padding: "11px 15px",
        }}>
          {result.ok ? "✅ " : "⚠️ "}{result.text}
        </p>
      )}

      {scope === "staff" && (
        <p style={{ marginTop: 12, fontSize: 14.5, color: "var(--warn-2)", fontWeight: 700 }}>
          🔒 Staff-only files are stored separately and are never searched when a student asks a question.
        </p>
      )}

      <div style={{ marginTop: 22, borderTop: "2px solid var(--divider)", paddingTop: 16 }}>
        <div style={{ fontSize: 13.5, fontWeight: 800, color: "var(--label)", marginBottom: 6 }}>
          READ A WORKSHEET
        </div>
        <p style={{ fontSize: 15, color: "var(--muted)", fontWeight: 600, marginBottom: 12 }}>
          Upload a worksheet PDF and get its questions back as a list. The file is
          read once and not stored, so this does not add it to what students see.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
          <input ref={sheetRef} type="file" accept=".pdf" aria-label="Worksheet PDF"
                 style={{ ...selectStyle, fontWeight: 600, maxWidth: 280 }} />
          <button
            onClick={readWorksheet}
            disabled={sheetBusy}
            className="role-pill"
            style={{
              border: "2px solid var(--primary)", background: "var(--surface)", color: "var(--primary-ink)",
              padding: "11px 22px", fontSize: 16, cursor: sheetBusy ? "wait" : "pointer",
            }}
          >
            {sheetBusy ? "Reading…" : "Pull out the questions"}
          </button>
        </div>
        {sheetError && (
          <p style={{ marginTop: 12, fontSize: 15, color: "var(--danger)", fontWeight: 700 }}>⚠️ {sheetError}</p>
        )}
        {sheet && (
          <div style={{ marginTop: 14 }}>
            <div style={{ fontSize: 14.5, color: "var(--muted-2)", fontWeight: 700, marginBottom: 8 }}>
              {sheet.questions.length} question{sheet.questions.length === 1 ? "" : "s"} found
              {sheet.title ? ` in “${sheet.title}”` : ""} · {sheet.pages} page{sheet.pages === 1 ? "" : "s"}
            </div>
            <ol style={{ listStyle: "none", display: "flex", flexDirection: "column", gap: 7 }}>
              {sheet.questions.map((q, i) => (
                <li key={`${q.number}-${i}`} style={{ display: "flex", gap: 10, background: "var(--surface-2)", border: "1px solid var(--border-soft)", borderRadius: 12, padding: "9px 13px" }}>
                  <span style={{ fontSize: 14.5, fontWeight: 800, color: "var(--primary-ink)", minWidth: 44 }}>
                    {q.number || "—"}
                  </span>
                  <span style={{ flex: 1, fontSize: 15, color: "var(--text)", fontWeight: 600 }}>{q.text}</span>
                  {q.marks > 0 && (
                    <span style={{ fontSize: 13.5, color: "var(--muted-2)", fontWeight: 700, whiteSpace: "nowrap" }}>
                      {q.marks} marks
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>

      <div style={{ marginTop: 22, borderTop: "2px solid var(--divider)", paddingTop: 16 }}>
        <div style={{ fontSize: 13.5, fontWeight: 800, color: "var(--label)", marginBottom: 10 }}>
          ALREADY UPLOADED FOR {SUBJECTS.find((s) => s.id === subjectId)?.full.toUpperCase()}
        </div>
        {docs === null && <p style={{ fontSize: 15, color: "var(--muted-2)", fontWeight: 600 }}>Loading…</p>}
        {docsError && <p style={{ fontSize: 15, color: "var(--danger)", fontWeight: 700 }}>⚠️ {docsError}</p>}
        {docs?.length === 0 && !docsError && (
          <p style={{ fontSize: 15, color: "var(--muted-2)", fontWeight: 600 }}>
            Nothing yet. Students asking about this subject are told materials haven&apos;t been uploaded.
          </p>
        )}
        {!!docs?.length && (
          <ul style={{ listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }}>
            {docs.map((d) => (
              <li key={d.name} style={{ display: "flex", alignItems: "center", gap: 10, background: "var(--surface-2)", border: "1px solid var(--border-soft)", borderRadius: 12, padding: "10px 14px" }}>
                <span style={{ fontSize: 18 }}>📄</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 15.5, fontWeight: 700, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.displayName}</span>
                  <span style={{ fontSize: 13, color: "var(--muted-2)", fontWeight: 600 }}>
                    {d.scope === "staff" ? "🔒 Staff only" : "🎒 All students"} · {d.sizeBytes < 1024 ? `${d.sizeBytes} B` : `${(d.sizeBytes / 1024).toFixed(1)} KB`}
                    {d.createTime ? ` · ${new Date(d.createTime).toLocaleDateString()}` : ""}
                  </span>
                </span>
                <button
                  onClick={() => remove(d)}
                  aria-label={`Remove ${d.displayName}`}
                  style={{ border: "2px solid var(--danger-border)", background: "var(--surface)", color: "var(--danger)", borderRadius: 999, padding: "6px 14px", fontSize: 14, fontWeight: 800, fontFamily: "inherit", cursor: "pointer" }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// Chat history survives a refresh and switching subjects, per tab.
//
// sessionStorage, not localStorage: school computers are shared, and a session
// store is wiped when the tab closes. Conversations containing any staff answer
// are never written at all, grades and teacher notes must not be left behind
// for the next person at the keyboard.
const chatKey = (subjectId: string) => `chat:${subjectId}`;

function loadChat(subjectId: string): Message[] | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(chatKey(subjectId)) || "null") as Message[] | null;
    return Array.isArray(saved) && saved.length ? saved : null;
  } catch {
    return null; // storage blocked or corrupt: just start fresh
  }
}

function saveChat(subjectId: string, messages: Message[]) {
  try {
    if (messages.some((m) => m.role === "teacher")) {
      sessionStorage.removeItem(chatKey(subjectId));
      return;
    }
    sessionStorage.setItem(chatKey(subjectId), JSON.stringify(messages.filter((m) => !m.isError)));
  } catch {
    /* storage full or blocked, persistence is a convenience, not a requirement */
  }
}

function clearChat(subjectId: string) {
  try { sessionStorage.removeItem(chatKey(subjectId)); } catch { /* ignore */ }
}

/**
 * Saved conversations, when the school has a database and the student signed in
 * with Google. Every call answers {enabled:false} rather than failing when
 * either is missing, and every failure here is swallowed: losing history is an
 * inconvenience, losing the assistant is not acceptable.
 *
 * sessionStorage above stays the fallback and the first paint. This only ever
 * replaces what is on screen when the server actually has something.
 */
const history = {
  async load(
    idToken: string | undefined,
    subjectId: string,
    conversationId?: string
  ): Promise<{ enabled: boolean; conversation?: SavedConversation | null; earlier?: ConversationSummary[] } | null> {
    if (!idToken) return null;
    const qs = new URLSearchParams({ subjectId, ...(conversationId ? { id: conversationId } : {}) });
    const res = await fetch(`/api/chats?${qs}`, { headers: { "x-google-id-token": idToken } }).catch(() => null);
    if (!res?.ok) return null;
    return res.json().catch(() => null);
  },
  async save(
    idToken: string | undefined,
    subjectId: string,
    conversationId: string | null,
    turns: Message[]
  ): Promise<{ conversationId?: string } | null> {
    if (!idToken) return null;
    const res = await fetch("/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-google-id-token": idToken },
      body: JSON.stringify({ subjectId, conversationId, turns }),
    }).catch(() => null);
    if (!res?.ok) return null;
    return res.json().catch(() => null);
  },
};

const welcome = (s: Subject): Message => ({
  from: "bot",
  text: `Hey! I'm your ${s.full} helper. Ask me about any chapter, topic or deadline, or tap one of these to start.`,
});

export default function StudyHub() {
  const [role, setRole]         = useState<Role>("student");
  const [chatOpen, setChatOpen] = useState(false);
  const [step, setStep]         = useState<"pick" | "chat">("pick");
  const [subject, setSubject]   = useState<Subject | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput]       = useState("");
  const [loading, setLoading]   = useState(false);
  const [showDot, setShowDot]   = useState(true);
  const [passcode, setPasscode] = useState("");
  // The server-side conversation this subject is appending to, when saved
  // history is switched on. null means the next turn starts a fresh one.
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [earlier, setEarlier] = useState<ConversationSummary[]>([]);
  // Inline instead of window.prompt(): native prompts are blocked in sandboxed
  // frames and look like a browser error in a live demo.
  const [askCode, setAskCode]   = useState(false);
  // A refused passcode shakes the box and turns it red. No sentence: the
  // gesture says "no" faster than a line of text, and the words still reach a
  // screen reader through the .sr-only live region below.
  const [wrong, setWrong]       = useState(false);
  const [shake, setShake]       = useState(false);
  const [checking, setChecking] = useState(false);

  const [theme, setTheme, dark] = useTheme();
  const { user, signIn, signOut } = useAuth();

  const bottomRef   = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  // Persist after every change to the open conversation.
  useEffect(() => {
    if (subject && messages.length > 1 && !messages[messages.length - 1]?.streaming) saveChat(subject.id, messages);
  }, [subject, messages]);

  const handleSubjectClick = async (s: Subject) => {
    setSubject(s);
    // Paint from sessionStorage first so the panel is never blank while the
    // network decides; the saved copy replaces it only if there is one.
    setMessages(loadChat(s.id) || [welcome(s)]);
    setStep("chat");
    setConversationId(null);
    setEarlier([]);

    const saved = await history.load(user?.idToken, s.id);
    if (!saved?.enabled) return;
    setEarlier(saved.earlier || []);
    if (saved.conversation?.messages?.length) {
      setConversationId(saved.conversation.id);
      setMessages([welcome(s), ...saved.conversation.messages]);
    }
  };

  /** Reopen one of this subject's earlier conversations. */
  const openEarlier = async (id: string) => {
    if (!subject) return;
    const saved = await history.load(user?.idToken, subject.id, id);
    if (!saved?.conversation) return;
    setConversationId(saved.conversation.id);
    setMessages([welcome(subject), ...saved.conversation.messages]);
  };

  const startOver = () => {
    if (!subject) return;
    clearChat(subject.id);
    setMessages([welcome(subject)]);
    // Detach from the stored conversation rather than deleting it: "new chat"
    // means start another one, not throw the last one away.
    setConversationId(null);
  };

  // Shared by the input box and the starter chips, so a tapped chip behaves
  // exactly like a typed question.
  const send = async (text: string) => {
    if (!text.trim() || loading || !subject) return;
    const updated: Message[] = [...messages, { from: "user", text: text.trim() }];
    setMessages(updated);
    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    setLoading(true);

    try {
      // The server builds the prompt and picks the data. This sends only the
      // transcript, the subject, and whatever staff credential this session has.
      let written = "";
      const reply = await streamFromAI(updated, subject.id, { passcode, idToken: user?.idToken }, (delta) => {
        written += delta;
        setMessages([...updated, { from: "bot", text: written, streaming: true }]);
      });
      // The server reports the role it actually granted; trust that, not the pill.
      if (reply.role !== role) setRole(reply.role);
      setMessages([...updated, { from: "bot", text: written, sources: reply.sources, role: reply.role }]);

      // Staff answers are never stored, the same rule sessionStorage follows:
      // rubrics and class performance must not outlive the person who asked.
      if (reply.role !== "teacher") {
        const turns: Message[] = [
          { from: "user", text: text.trim() },
          { from: "bot", text: written, sources: reply.sources },
        ];
        const saved = await history.save(user?.idToken, subject.id, conversationId, turns);
        if (saved?.conversationId) setConversationId(saved.conversationId);
      }
    } catch (err) {
      console.error(err);
      setMessages([...updated, { from: "bot", text: (err as Error).message, isError: true }]);
    }
    setLoading(false);
  };

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    e.target.style.height = "auto";
    e.target.style.height = Math.min(e.target.scrollHeight, 120) + "px";
  };

  // Signing out must leave nothing behind for the next person at the desk:
  // auth.tsx clears session storage, and this clears what React still holds.
  const handleSignOut = () => {
    signOut();
    setRole("student"); setPasscode(""); setAskCode(false);
    setChatOpen(false); setStep("pick"); setSubject(null); setMessages([]); setConversationId(null); setEarlier([]);
  };

  const firstName = user && user.name !== "Guest" ? user.name.split(" ")[0] : "";

  const openChat  = () => { setChatOpen(true); setShowDot(false); };
  const closeChat = () => setChatOpen(false);
  const goBack    = () => { setStep("pick"); setSubject(null); setMessages([]); setConversationId(null); setEarlier([]); };

  // Starters show only while the conversation hasn't really begun.
  const starters = subject ? (STARTERS[subject.id] || DEFAULT_STARTERS) : [];
  const showStarters = step === "chat" && messages.length === 1 && !loading;

  return (
    <>

      {/* ═══════════════ PAGE ═══════════════ */}
      <div className="page-wrapper">

        <nav className="top-nav">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ fontSize: 28 }}>🎓</span>
            <span className="display" style={{ fontSize: 22, fontWeight: 700, color: "var(--text)" }}>
              Middletown High
            </span>
            <span className="nav-label" style={{ color: "var(--border)" }}>|</span>
            <span className="nav-label" style={{ fontSize: 15, color: "var(--muted-2)", fontWeight: 600 }}>Study Hub</span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {askCode && (
              // A real <form>: Enter-to-submit comes free from the platform, and
              // the button makes it discoverable instead of Enter-only.
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const code = String(new FormData(e.currentTarget).get("code") ?? "").trim();
                  if (!code || checking) return;
                  setChecking(true);
                  setWrong(false);
                  // Ask the server before flipping the UI, otherwise any string
                  // looks accepted until the first answer comes back downgraded.
                  // /api/documents is staff-only and spends no model tokens, so
                  // it doubles as the passcode check. Only an explicit 403 is a
                  // rejection: on any other failure the per-request check in
                  // app/api/chat/route.ts is still the real boundary.
                  const res = await fetch(`/api/documents?subjectId=${FIRST_SUBJECT.id}`, {
                    headers: staffHeaders({ passcode: code }),
                  }).catch(() => null);
                  setChecking(false);
                  if (res?.status === 403) {
                    setWrong(true);
                    // Off then on again, so a second wrong try shakes again
                    // instead of sitting on a finished animation.
                    setShake(false);
                    requestAnimationFrame(() => setShake(true));
                    setTimeout(() => setShake(false), 520);
                    return;
                  }
                  setPasscode(code);
                  setRole("teacher");
                  setAskCode(false);
                }}
                style={{ display: "flex", gap: 6, alignItems: "center" }}
              >
                <input
                  name="code"
                  type="password"
                  autoFocus
                  placeholder="Staff passcode"
                  aria-label="Staff passcode"
                  className={shake ? "shake" : undefined}
                  onKeyDown={(e) => { if (e.key === "Escape") { setAskCode(false); setWrong(false); } }}
                  onChange={() => wrong && setWrong(false)}
                  aria-invalid={wrong}
                  style={{
                    width: 150, padding: "8px 14px", borderRadius: 999, fontSize: 15,
                    fontFamily: "inherit", border: `2px solid ${wrong ? "var(--danger-ring)" : "var(--primary)"}`,
                    background: "var(--surface)", color: "var(--text)", fontWeight: 600,
                  }}
                />
                <button type="submit" disabled={checking} className="role-pill" style={{ border: "2px solid var(--primary-strong)", background: checking ? "var(--primary-weak)" : "var(--primary-strong)", color: "#fff", cursor: checking ? "wait" : "pointer" }}>
                  {checking ? "Checking…" : "Unlock"}
                </button>
                <button type="button" className="role-pill" onClick={() => { setAskCode(false); setWrong(false); }} style={{ border: "2px solid var(--border)", background: "var(--surface)", color: "var(--muted)" }}>
                  Cancel
                </button>
                <span className="sr-only" role="alert">{wrong ? "That passcode is not right." : ""}</span>
              </form>
            )}
            {!askCode && <ThemeToggle choice={theme} onChange={setTheme} />}
            {/* While authenticating, the pills are noise and overflow the nav. */}
            {!askCode && user && <span className="nav-label" style={{ fontSize: 14, color: "var(--muted-2)", fontWeight: 600 }}>I&apos;m a</span>}
            {!askCode && user && ([["student", "🎒", "Student"], ["teacher", "🍎", "Teacher"]] as const).map(([r, emoji, label]) => (
              <button
                key={r}
                className="role-pill"
                aria-pressed={role === r}
                onClick={async () => {
                  if (r === "student") {
                    // Don't leave staff answers on screen for the next person.
                    if (role === "teacher") goBack();
                    setPasscode(""); setRole("student"); setAskCode(false);
                    return;
                  }
                  setWrong(false);
                  // A teacher signed in with Google needs no passcode: ask the
                  // server whether this identity is on its staff list, and only
                  // fall back to the box when it is not. /api/documents is
                  // staff-only and spends no model tokens, so it answers that
                  // question for free.
                  if (user?.idToken && !checking) {
                    setChecking(true);
                    const res = await fetch(`/api/documents?subjectId=${FIRST_SUBJECT.id}`, {
                      headers: staffHeaders({ idToken: user.idToken }),
                    }).catch(() => null);
                    setChecking(false);
                    if (res?.ok) { setRole("teacher"); setAskCode(false); return; }
                  }
                  setAskCode(true);
                }}
                style={{
                  border: `2px solid ${role === r ? "var(--primary)" : "var(--border)"}`,
                  background: role === r ? "var(--primary-soft)" : "var(--surface)",
                  color: role === r ? "var(--primary-ink)" : "var(--muted)",
                }}
              >
                {emoji} {label}
              </button>
            ))}
            {!askCode && user && <AccountChip user={user} onSignOut={handleSignOut} />}
          </div>
        </nav>

        <div className="content-container">

          {!user && <SignInPage onSignIn={signIn} dark={dark} />}
          {user && (<>

          {/* Greeting */}
          <div style={{ marginBottom: 38 }}>
            <h1 className="display" style={{ fontSize: 38, fontWeight: 700, color: "var(--text)", marginBottom: 6, lineHeight: 1.15 }}>
              {greeting()}{firstName && `, ${firstName}`} <span style={{ display: "inline-block" }}>👋</span>
            </h1>
            <p style={{ fontSize: 17.5, color: "var(--muted)", fontWeight: 600 }}>
              Grade 12. Pick a subject and ask me anything.
            </p>
          </div>

          {/* Announcements */}
          <section style={{ marginBottom: 42 }}>
            <div className="section-label">What&apos;s happening</div>
            <div className="announcements">
              {ANNOUNCEMENTS.map((a, i) => (
                <div key={i} style={{ background: a.bg, border: `2px solid ${a.border}`, borderRadius: 16, padding: "14px 18px", display: "flex", gap: 12, alignItems: "flex-start" }}>
                  <span style={{ fontSize: 22, lineHeight: 1.3, flexShrink: 0 }}>{a.emoji}</span>
                  <span style={{ background: a.tagColor, color: "#fff", fontSize: 12, fontWeight: 800, borderRadius: 999, padding: "4px 11px", whiteSpace: "nowrap", letterSpacing: ".02em", flexShrink: 0, marginTop: 1 }}>
                    {a.tag}
                  </span>
                  <span style={{ fontSize: 16, color: "var(--text-2)", fontWeight: 600 }}>{a.text}</span>
                </div>
              ))}
            </div>
          </section>

          {/* Subjects */}
          <section>
            <div className="section-label">Your subjects</div>
            <div className="subject-grid">
              {SUBJECTS.map((s) => (
                <button
                  key={s.id}
                  className="subject-card"
                  aria-label={`Ask the ${s.full} assistant`}
                  onClick={() => { openChat(); handleSubjectClick(s); }}
                  style={{ background: `${s.color}${dark ? "26" : "14"}`, borderColor: `${s.color}${dark ? "4D" : "2E"}` }}
                >
                  <span className="subject-emoji">{s.icon}</span>
                  <div style={{ fontSize: 19, fontWeight: 800, color: "var(--text)", marginBottom: 3 }}>{s.name}</div>
                  <div style={{ fontSize: 14.5, color: dark ? lift(s.color, 0.45) : s.color, fontWeight: 700 }}>Ask me →</div>
                </button>
              ))}
            </div>
          </section>

          {role === "teacher" && (
            <div style={{ marginTop: 32, background: "var(--warn-bg)", border: "2px solid var(--warn-border)", borderRadius: 16, padding: "16px 20px" }}>
              <span style={{ fontSize: 16, fontWeight: 800, color: "var(--warn)" }}>🍎 Teacher mode: </span>
              <span style={{ fontSize: 16, color: "var(--warn-2)", fontWeight: 600 }}>
                subject chats now include class analytics, grade data and teacher notes.
              </span>
            </div>
          )}

          {role === "teacher" && <TeacherUpload staff={{ passcode, idToken: user?.idToken }} />}
          </>)}
        </div>
      </div>

      {/* ═══════════════ HELPER ORB ═══════════════ */}
      {user && !chatOpen && <HelperOrb onOpen={openChat} busy={loading} showDot={showDot} />}

      {/* ═══════════════ CHAT WIDGET ═══════════════ */}
      {user && chatOpen && (
        <div className="chat-widget" role="dialog" aria-label="Study assistant">

          {/* Header */}
          <div style={{ padding: "14px 16px", borderBottom: "1px solid var(--divider)", display: "flex", alignItems: "center", gap: 10, background: "var(--surface)" }}>
            {step === "chat" && <button className="icon-btn" onClick={goBack} aria-label="Back to subjects" style={{ fontSize: 20 }}>←</button>}
            <div style={{ width: 42, height: 42, borderRadius: 14, background: subject ? `${subject.color}1A` : "var(--surface-3)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>
              {subject ? subject.icon : "🎓"}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="display" style={{ fontWeight: 600, fontSize: 17, color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {step === "chat" && subject ? subject.full : "Study Assistant"}
              </div>
              <div style={{ fontSize: 13.5, color: "var(--muted-2)", fontWeight: 600 }}>
                {step === "chat" ? (role === "teacher" ? "🍎 Teacher view" : "🎒 Student view") : "Pick a subject"}
              </div>
            </div>
            {step === "chat" && earlier.length > 1 && (
              // Saved history only earns its keep if you can get back to it.
              // A select, not a custom menu: it is keyboard and screen-reader
              // correct for free, and this is a corner of the panel.
              <select
                className="icon-btn"
                aria-label="Earlier conversations"
                title="Earlier conversations"
                value={conversationId || ""}
                onChange={(e) => e.target.value && openEarlier(e.target.value)}
                style={{ fontSize: 13, fontWeight: 700, maxWidth: 120, fontFamily: "inherit" }}
              >
                {!conversationId && <option value="">Earlier…</option>}
                {earlier.map((c) => (
                  <option key={c.id} value={c.id}>
                    {(c.opener || "Conversation").slice(0, 38)}
                  </option>
                ))}
              </select>
            )}
            {step === "chat" && messages.length > 1 && (
              <button className="icon-btn" onClick={startOver} aria-label="Start a new conversation" title="Start over" style={{ fontSize: 14, fontWeight: 800 }}>
                ↺ New
              </button>
            )}
            <button className="icon-btn" onClick={closeChat} aria-label="Close" style={{ fontSize: 24 }}>×</button>
          </div>

          {/* Subject picker */}
          {step === "pick" && (
            <div style={{ flex: 1, overflowY: "auto", padding: "16px 14px" }}>
              <p style={{ fontSize: 16, color: "var(--muted)", padding: "0 4px 14px", fontWeight: 600 }}>
                What do you need help with?
              </p>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                {SUBJECTS.map((s) => (
                  <button
                    key={s.id}
                    className="subject-card"
                    onClick={() => handleSubjectClick(s)}
                    style={{ background: `${s.color}${dark ? "26" : "14"}`, borderColor: `${s.color}${dark ? "4D" : "2E"}`, padding: "16px 14px", borderRadius: 18 }}
                  >
                    <span style={{ fontSize: 26, display: "block", marginBottom: 8 }}>{s.icon}</span>
                    <div style={{ fontSize: 15.5, fontWeight: 800, color: "var(--text)", lineHeight: 1.25 }}>{s.name}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Chat */}
          {step === "chat" && (
            <>
              <div style={{ flex: 1, overflowY: "auto", padding: "18px 16px", display: "flex", flexDirection: "column", gap: 14 }}>
                {messages.map((m, i) => (
                  <div key={i} className="chat-message" style={{ display: "flex", justifyContent: m.from === "user" ? "flex-end" : "flex-start" }}>
                    <div style={{
                      maxWidth: "86%", padding: "12px 16px",
                      borderRadius: m.from === "user" ? "20px 20px 6px 20px" : "20px 20px 20px 6px",
                      background: m.from === "user" ? "linear-gradient(140deg, #6366F1, #8B5CF6)" : m.isError ? "var(--danger-bg)" : "var(--surface-3)",
                      color: m.from === "user" ? "#fff" : m.isError ? "var(--danger)" : "var(--text-2)",
                      border: m.isError ? "2px solid var(--danger-border)" : "none",
                      /* 13px -> 16px. This is the text students actually read. */
                      fontSize: 16, lineHeight: 1.6, fontWeight: m.from === "user" ? 600 : 500,
                    }}>
                      {m.from === "bot" && !m.isError
                        // Model output is markdown. react-markdown renders it without
                        // raw HTML, so a prompt-injected <script> stays inert text.
                        ? <div className="md"><Markdown>{m.text}</Markdown></div>
                        : m.text}

                      {/* Where the answer came from. This is the difference between
                          "trust me" and "here is the document I read it in". */}
                      {!!m.sources?.length && (
                        <div style={{ marginTop: 10, paddingTop: 9, borderTop: "1px solid var(--border)", display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                          <span style={{ fontSize: 12.5, color: "var(--label)", fontWeight: 800 }}>SOURCE</span>
                          {m.sources.map((src) => (
                            <span key={src} style={{ fontSize: 13, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 999, padding: "3px 10px", fontWeight: 700, color: "var(--text-2)" }}>
                              📄 {src}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}

                {/* Starter chips, only before the student has asked anything */}
                {showStarters && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
                    {starters.map((q) => (
                      <button key={q} className="starter-chip" onClick={() => send(q)}>{q}</button>
                    ))}
                  </div>
                )}

                {loading && !messages[messages.length - 1]?.streaming && (
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <div style={{ background: "var(--surface-3)", borderRadius: "20px 20px 20px 6px", padding: "14px 18px", display: "flex", gap: 5, alignItems: "center" }}>
                      {[0, 0.18, 0.36].map((delay, i) => (
                        <span key={i} style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--primary-weak)", display: "inline-block", animation: `typingDot 1.1s ${delay}s infinite` }} />
                      ))}
                    </div>
                    {/* Most of the wait is document search before the first word
                        (measured ~8s of an 8.1s answer), so say that honestly. */}
                    <span style={{ fontSize: 14, color: "var(--muted-2)", fontWeight: 600 }}>📚 checking your course notes…</span>
                  </div>
                )}
                <div ref={bottomRef} />
              </div>

              {/* Input */}
              <div style={{ padding: "12px 14px 14px", borderTop: "1px solid var(--divider)", display: "flex", gap: 10, alignItems: "flex-end" }}>
                <textarea
                  ref={textareaRef}
                  value={input}
                  onChange={handleTextareaChange}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }}
                  placeholder="Ask me anything…"
                  aria-label="Your question"
                  rows={1}
                  style={{
                    flex: 1, background: "var(--surface-2)", border: "2px solid var(--border)", borderRadius: 16,
                    padding: "12px 15px", fontSize: 16, color: "var(--text)", resize: "none",
                    fontFamily: "inherit", fontWeight: 600, lineHeight: 1.5, maxHeight: 120,
                    transition: "border-color .15s, background .15s",
                  }}
                  onFocus={(e) => { e.target.style.borderColor = "var(--primary-weak)"; e.target.style.background = "var(--surface)"; }}
                  onBlur={(e) => { e.target.style.borderColor = "var(--border)"; e.target.style.background = "var(--surface-2)"; }}
                />
                <button className="send-btn" onClick={() => send(input)} disabled={loading || !input.trim()} aria-label="Send">
                  <svg width="19" height="19" fill="none" stroke="#fff" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true">
                    <line x1="22" y1="2" x2="11" y2="13" />
                    <polygon points="22 2 15 22 11 13 2 9 22 2" />
                  </svg>
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
