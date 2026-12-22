// Subject registry and prompt construction.
//
// Course content used to be hardcoded here and pasted into the prompt. It now
// lives in Gemini File Search Stores as uploaded documents, so this file only
// knows which subjects exist and how the assistant should behave.
import type { Role } from "./types";

export const SUBJECT_NAMES = {
  math: "Mathematics",
  physics: "Physics",
  chemistry: "Chemistry",
  biology: "Biology",
  english: "English Literature",
  history: "History",
  geography: "Geography",
  cs: "Computer Science",
  economics: "Economics",
  french: "French",
  art: "Visual Arts",
  pe: "Physical Education",
} as const;

/** A subject id the server will serve. Narrowed from `string` by isSubject. */
export type SubjectId = keyof typeof SUBJECT_NAMES;

export function isSubject(subjectId: unknown): subjectId is SubjectId {
  // Object.hasOwn, not a truthiness check: SUBJECT_NAMES["__proto__"] would
  // otherwise return Object.prototype and sail past the guard. TypeScript does
  // not help here, because the value arrives as JSON from the network.
  return typeof subjectId === "string" && Object.hasOwn(SUBJECT_NAMES, subjectId);
}

/**
 * @param role      "student" or "teacher", already verified by the caller.
 * @param subjectId validated subject id.
 * @param hasDocs   whether any store was found for this subject.
 */
export function buildSystemPrompt(role: Role, subjectId: unknown, hasDocs: boolean): string | null {
  if (!isSubject(subjectId)) return null;
  const name = SUBJECT_NAMES[subjectId];
  // Without this the model reads every date in the syllabus as still to come,
  // so a final that has already happened is announced as upcoming. School time,
  // not the server's UTC.
  const today = new Date().toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    dateStyle: "full",
  });

  if (!hasDocs) {
    // Honesty beats a plausible guess. Inventing a deadline for a student is
    // worse than admitting the school has not uploaded anything yet.
    return `
You are the ${name} study assistant for Middletown High School.

No course documents have been uploaded for ${name} yet, so you have no syllabus,
no deadlines and no chapter content to draw on.

Tell the student warmly that materials for this subject have not been uploaded
yet and they should check with their teacher. Do NOT invent syllabus topics,
exam dates, chapter numbers or deadlines under any circumstances. You may still
answer general study-skills questions.
`.trim();
  }

  const base = `
You are the ${name} study assistant for Middletown High School, helping Grade 12
students (17-18 years old). Today is ${today}. Write US English.

Answer ONLY from the attached course documents. They are the single source of
truth for syllabus content, chapter topics, deadlines and exam dates.

- If the documents do not cover something, say so plainly and suggest the
  student ask their teacher. Never guess a date, chapter number or deadline.
- Name the chapter or unit a topic belongs to when you can.
- Keep it short, warm and plain-spoken. These are teenagers, not colleagues.
- Use markdown: short bullet lists for multi-part answers, bold for dates and
  chapter names.
- Write maths in plain Unicode, never LaTeX: no dollar-sign or backslash
  delimiters and no backslash commands. Write b² - 4ac, sin²θ + cos²θ = 1,
  x = (-b ± √(b²-4ac))/2a. The page renders markdown but not LaTeX, so a
  dollar-wrapped formula reaches the student looking exactly like that.
- Mention a relevant upcoming deadline when it genuinely helps. Compare every
  date in the documents against today first: say a date has passed when it has,
  and never call it upcoming.
`.trim();

  if (role === "teacher") {
    return `${base}

STAFF ACCESS: this user is verified staff. Staff-only documents (grading
rubrics, class performance, teacher notes) are included in your sources and you
may discuss them freely.`;
  }

  // No "do not reveal staff data" instruction, because staff documents are not
  // searched for this request. There is nothing present to withhold.
  return base;
}
