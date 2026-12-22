// Pull the questions out of a worksheet PDF.
//
// A teacher uploads a worksheet, the model reads it and returns its questions
// as structured data. This is NOT retrieval: the file is sent to the model
// directly and nothing is indexed or stored, so a worksheet can be examined
// without becoming something the assistant will quote at students. Uploading it
// for them is still /api/upload.
//
// The hard part is not reading the text, it is deciding what counts as a
// question. A worksheet's header, its instructions ("Show all working"), its
// worked example and its marks column all read like content; only some of it
// is a question. That judgement is what scripts/worksheet-eval.mjs scores.
import { isSubject, SUBJECT_NAMES } from "./_data.js";
import { readRaw, json } from "./_http.js";
import { verifyRole } from "./_auth.js";
import { rateLimit } from "./_limit.js";

// Same ceiling as /api/upload: Vercel's Hobby plan refuses bodies over 4.5MB
// before the function runs at all.
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 50_000;

// A PDF is charged per page as an image, so a long document is the expensive
// case. A worksheet is a handful of pages; anything longer is a mistake worth
// refusing rather than billing for.
const MAX_PAGES = 12;

// Extraction reads a page image, which Flash-Lite is noticeably worse at than
// Flash. This is a staff action a few times a term, not a per-student cost, so
// it uses the better model and says so.
const MODEL = process.env.GEMINI_EXTRACT_MODEL || "gemini-flash-latest";

const SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          number: { type: "string", description: "As printed, e.g. 3 or 3(b). Empty if unnumbered." },
          text: { type: "string", description: "The question itself, without its number or mark allocation." },
          marks: { type: "integer", description: "0 when no marks are printed for this question." },
        },
        required: ["number", "text", "marks"],
      },
    },
    title: { type: "string" },
  },
  required: ["questions", "title"],
};

const INSTRUCTION = `
You are reading a high school worksheet and listing the questions a student is
asked to answer.

Include every question the student is asked to answer, in the order printed:
every numbered question, every lettered sub-part as its own entry, and any
unnumbered question such as a bonus or extension task. Leave number empty for
an unnumbered one.

Do NOT include:
- the worksheet's title, the subject, the date, the teacher's name or the class
- general instructions such as "answer all questions" or "show your working"
- a worked example, a model answer or anything the sheet has already answered
- section headings
- the mark allocation as text; it goes in the marks field as a number

Keep each question's wording as printed. Do not rephrase, answer, or merge two
questions into one.
`.trim();

/** How many pages a PDF claims, cheaply, without parsing it properly. */
export function countPdfPages(buf) {
  // shortcut: counts /Type /Page occurrences rather than walking the page tree.
  // Over-counts a PDF that mentions the token elsewhere, which fails safe: it
  // refuses a file rather than billing for one. Use a real parser if a valid
  // worksheet is ever rejected.
  const matches = buf.toString("latin1").match(/\/Type\s*\/Page[^s]/g);
  return matches ? matches.length : 1;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  if ((await verifyRole(req)) !== "teacher") {
    return json(res, 403, { error: "Staff access required to read a worksheet." });
  }

  // Staff-only, but still a billed model call, and a page of PDF costs more
  // than a chat question.
  const limit = rateLimit(req);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(limit.retryAfter));
    return json(res, 429, { error: `Too many worksheets at once. Try again in ${limit.retryAfter} seconds.` });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return json(res, 500, { error: "GEMINI_API_KEY is not set on the server." });

  const url = new URL(req.url, "http://localhost");
  const subjectId = url.searchParams.get("subjectId");
  if (!isSubject(subjectId)) return json(res, 400, { error: "Unknown subject." });

  const contentType = (req.headers["content-type"] || "").split(";")[0].trim();
  if (contentType !== "application/pdf") {
    return json(res, 415, { error: "Upload the worksheet as a PDF." });
  }

  let buf;
  try {
    buf = await readRaw(req, MAX_BYTES);
  } catch (err) {
    if (err.message === "TOO_LARGE") return json(res, 413, { error: "Worksheet is larger than 4MB." });
    return json(res, 400, { error: `Could not read the upload: ${err.message}` });
  }
  if (!buf.length) return json(res, 400, { error: "The uploaded file is empty." });

  const pages = countPdfPages(buf);
  if (pages > MAX_PAGES) {
    return json(res, 413, {
      error: `That looks like ${pages} pages. Worksheets up to ${MAX_PAGES} pages only, a whole textbook costs real money to read.`,
    });
  }

  try {
    const res2 = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: INSTRUCTION }] },
        contents: [{
          role: "user",
          parts: [
            { text: `This is a Grade 12 ${SUBJECT_NAMES[subjectId]} worksheet. List its questions.` },
            { inline_data: { mime_type: "application/pdf", data: buf.toString("base64") } },
          ],
        }],
        generationConfig: {
          // A schema, not a "reply with JSON" instruction: the model is
          // constrained to this shape rather than asked nicely for it, so the
          // parse below cannot fail on a chatty preamble.
          responseMimeType: "application/json",
          responseSchema: SCHEMA,
          temperature: 0,
          maxOutputTokens: 4000,
        },
      }),
    });

    const data = await res2.json().catch(() => ({}));
    if (!res2.ok) {
      const msg = data?.error?.message || `Extraction failed (HTTP ${res2.status})`;
      return json(res2.status === 429 ? 429 : 502, { error: msg });
    }

    const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    if (!raw.trim()) return json(res, 502, { error: "The model returned nothing for this worksheet." });

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return json(res, 502, { error: "The model's answer was not valid JSON." });
    }

    const questions = (Array.isArray(parsed.questions) ? parsed.questions : [])
      .filter((q) => q && typeof q.text === "string" && q.text.trim())
      .map((q) => ({
        number: String(q.number ?? "").trim(),
        text: q.text.trim(),
        marks: Number.isFinite(q.marks) ? Number(q.marks) : 0,
      }));

    return json(res, 200, {
      ok: true,
      title: typeof parsed.title === "string" ? parsed.title.trim() : "",
      pages,
      model: MODEL,
      questions,
    });
  } catch (err) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return json(res, 504, { error: "Reading the worksheet took too long. Try a shorter one." });
    }
    return json(res, 502, { error: `Extraction failed: ${err.message}` });
  }
}
