// Teacher-only document upload.
//
// The browser POSTs the file as the raw request body with metadata in the query
// string, so no multipart parser is needed on this side. Gemini's ingest
// endpoint does want multipart, which FormData and Blob build without a
// dependency.
import { isSubject, SUBJECT_NAMES } from "@/lib/data";
import { ensureStore, uploadDocument, SCOPES } from "@/lib/stores";
import { verifyRole } from "@/lib/auth";
import { json, readCapped } from "@/lib/http";
import { isAllowedType } from "@/lib/files";
import type { Scope } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Vercel's Hobby plan rejects request bodies over 4.5MB before this function
// ever runs, so cap below that and give a clear message instead of a platform
// error.
const MAX_BYTES = 4 * 1024 * 1024;

export async function POST(req: Request): Promise<Response> {
  // Uploading changes what every student is told, so this is staff-only and the
  // credential is checked before a single byte is read, and before the server
  // admits anything about its own configuration.
  if ((await verifyRole(req)) !== "teacher") {
    return json(403, { error: "Staff access required to upload documents." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return json(500, { error: "GEMINI_API_KEY is not set on the server." });

  const params = new URL(req.url).searchParams;
  const subjectId = params.get("subjectId");
  const scope: Scope = params.get("scope") === SCOPES.STAFF ? SCOPES.STAFF : SCOPES.SHARED;
  const rawName = (params.get("filename") || "document").slice(0, 120);
  // Strip anything path-like; this becomes a display name students can see.
  const filename = rawName.replace(/[^\w.\- ]+/g, "_");

  if (!isSubject(subjectId)) return json(400, { error: "Unknown subject." });

  const contentType = (req.headers.get("content-type") || "").split(";")[0]!.trim();
  if (!isAllowedType(contentType)) {
    return json(415, {
      error: `Unsupported file type "${contentType || "unknown"}". Upload a PDF, DOCX, TXT, MD or HTML file.`,
    });
  }

  let buf: Uint8Array;
  try {
    buf = await readCapped(req, MAX_BYTES);
  } catch (err) {
    if ((err as Error).message === "TOO_LARGE") {
      return json(413, { error: "File is larger than 4MB. Split it or upload a smaller export." });
    }
    return json(400, { error: `Could not read the upload: ${(err as Error).message}` });
  }
  if (!buf.length) return json(400, { error: "The uploaded file is empty." });

  try {
    const store = await ensureStore(apiKey, subjectId, scope);
    // Chunking and embedding a large PDF is slow; the helper allows more time
    // than a chat call for that reason.
    await uploadDocument(apiKey, store, filename, buf, contentType);

    return json(200, {
      ok: true,
      filename,
      subject: SUBJECT_NAMES[subjectId],
      scope,
      visibleTo: scope === SCOPES.STAFF ? "staff only" : "all students",
    });
  } catch (err) {
    const name = (err as Error).name;
    if (name === "TimeoutError" || name === "AbortError") {
      return json(504, { error: "The document took too long to process. Try a smaller file." });
    }
    return json(502, { error: `Upload failed: ${(err as Error).message}` });
  }
}

export const GET = () => json(405, { error: "Method not allowed" });
