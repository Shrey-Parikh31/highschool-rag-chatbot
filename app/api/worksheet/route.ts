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
import { isSubject, SUBJECT_NAMES } from "@/lib/data";
import { verifyRole } from "@/lib/auth";
import { rateLimit } from "@/lib/limit";
import { json, readCapped } from "@/lib/http";
import { countPdfPages } from "@/lib/files";
import type { WorksheetQuestion } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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

/** Base64 without pulling in Buffer semantics the Web runtime lacks. */
const toBase64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

export async function POST(req: Request): Promise<Response> {
  if ((await verifyRole(req)) !== "teacher") {
    return json(403, { error: "Staff access required to read a worksheet." });
  }

  // Staff-only, but still a billed model call, and a page of PDF costs more
  // than a chat question.
  const limit = rateLimit(req);
  if (!limit.allowed) {
    return Response.json(
      { error: `Too many worksheets at once. Try again in ${limit.retryAfter} seconds.` },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } }
    );
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return json(500, { error: "GEMINI_API_KEY is not set on the server." });

  const subjectId = new URL(req.url).searchParams.get("subjectId");
  if (!isSubject(subjectId)) return json(400, { error: "Unknown subject." });

  const contentType = (req.headers.get("content-type") || "").split(";")[0]!.trim();
  if (contentType !== "application/pdf") {
    return json(415, { error: "Upload the worksheet as a PDF." });
  }

  let buf: Uint8Array;
  try {
    buf = await readCapped(req, MAX_BYTES);
  } catch (err) {
    if ((err as Error).message === "TOO_LARGE") return json(413, { error: "Worksheet is larger than 4MB." });
    return json(400, { error: `Could not read the upload: ${(err as Error).message}` });
  }
  if (!buf.length) return json(400, { error: "The uploaded file is empty." });

  const pages = countPdfPages(buf);
  if (pages > MAX_PAGES) {
    return json(413, {
      error: `That looks like ${pages} pages. Worksheets up to ${MAX_PAGES} pages only, a whole textbook costs real money to read.`,
    });
  }

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: INSTRUCTION }] },
        contents: [
          {
            role: "user",
            parts: [
              { text: `This is a Grade 12 ${SUBJECT_NAMES[subjectId]} worksheet. List its questions.` },
              { inline_data: { mime_type: "application/pdf", data: toBase64(buf) } },
            ],
          },
        ],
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

    const data = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    if (!res.ok) {
      return json(res.status === 429 ? 429 : 502, {
        error: data?.error?.message || `Extraction failed (HTTP ${res.status})`,
      });
    }

    const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    if (!raw.trim()) return json(502, { error: "The model returned nothing for this worksheet." });

    let parsed: { questions?: unknown; title?: unknown };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return json(502, { error: "The model's answer was not valid JSON." });
    }

    const questions: WorksheetQuestion[] = (Array.isArray(parsed.questions) ? parsed.questions : [])
      .filter((q): q is { number?: unknown; text: string; marks?: unknown } =>
        Boolean(q) && typeof (q as { text?: unknown }).text === "string" && (q as { text: string }).text.trim() !== ""
      )
      .map((q) => ({
        number: String(q.number ?? "").trim(),
        text: q.text.trim(),
        marks: Number.isFinite(Number(q.marks)) ? Number(q.marks) : 0,
      }));

    return json(200, {
      ok: true,
      title: typeof parsed.title === "string" ? parsed.title.trim() : "",
      pages,
      model: MODEL,
      questions,
    });
  } catch (err) {
    const name = (err as Error).name;
    if (name === "TimeoutError" || name === "AbortError") {
      return json(504, { error: "Reading the worksheet took too long. Try a shorter one." });
    }
    return json(502, { error: `Extraction failed: ${(err as Error).message}` });
  }
}

export const GET = () => json(405, { error: "Method not allowed" });
