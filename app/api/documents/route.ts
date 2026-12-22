// Staff-only document manager: list and delete what has been uploaded.
//
// Without this, a file uploaded by mistake keeps being cited to students until
// someone rebuilds the store by hand.
//
//   GET    /api/documents?subjectId=math
//   DELETE /api/documents?subjectId=math&scope=staff&name=fileSearchStores/.../documents/...
import { isSubject } from "@/lib/data";
import { findStore, listDocuments, deleteDocument, SCOPES } from "@/lib/stores";
import { verifyRole } from "@/lib/auth";
import { json } from "@/lib/http";
import { ownsDocument } from "@/lib/files";
import type { Scope, StoredDocument } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Listing reveals staff-only filenames and deleting changes what students are
 *  told, so both are staff-only. Checked FIRST: a stranger should learn nothing
 *  from this endpoint, the server's configuration included, and the sign-in UI
 *  reads a 403 here as "that credential is wrong", which a 500 would hide. */
async function gate(req: Request): Promise<{ apiKey: string; subjectId: string } | Response> {
  if ((await verifyRole(req)) !== "teacher") {
    return json(403, { error: "Staff access required." });
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return json(500, { error: "GEMINI_API_KEY is not set on the server." });

  const subjectId = new URL(req.url).searchParams.get("subjectId");
  if (!isSubject(subjectId)) return json(400, { error: "Unknown subject." });
  return { apiKey, subjectId };
}

export async function GET(req: Request): Promise<Response> {
  const ok = await gate(req);
  if (ok instanceof Response) return ok;

  try {
    const out: StoredDocument[] = [];
    for (const scope of [SCOPES.SHARED, SCOPES.STAFF] as Scope[]) {
      const store = await findStore(ok.apiKey, ok.subjectId, scope);
      if (!store) continue;
      for (const d of await listDocuments(ok.apiKey, store)) out.push({ ...d, scope });
    }
    return json(200, { documents: out });
  } catch (err) {
    return json(502, { error: `Document store error: ${(err as Error).message}` });
  }
}

export async function DELETE(req: Request): Promise<Response> {
  const ok = await gate(req);
  if (ok instanceof Response) return ok;

  const params = new URL(req.url).searchParams;
  const scope: Scope = params.get("scope") === SCOPES.STAFF ? SCOPES.STAFF : SCOPES.SHARED;
  const name = params.get("name") || "";

  try {
    const store = await findStore(ok.apiKey, ok.subjectId, scope);
    if (!ownsDocument(store, name)) {
      return json(400, { error: "That document does not belong to this subject." });
    }
    await deleteDocument(ok.apiKey, name);
    return json(200, { ok: true });
  } catch (err) {
    return json(502, { error: `Document store error: ${(err as Error).message}` });
  }
}
