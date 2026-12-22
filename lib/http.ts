// Request and response helpers.
//
// Much smaller than the Vercel-function version it replaces. That file existed
// mostly to paper over body parsing: the platform populated req.body as an
// object, a string or a Buffer depending on content type, and reading the
// stream after it had already been consumed would hang until the timeout. A Web
// Request has .json() and .body, so all of that is gone.

export const json = (status: number, payload: unknown): Response =>
  Response.json(payload, { status });

/**
 * Read a request body to bytes, refusing anything over the cap.
 *
 * Checks the declared length first, to refuse a large upload without reading
 * it, and then counts the bytes as they arrive, because Content-Length is a
 * claim by the client and not a fact.
 */
export async function readCapped(req: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new Error("TOO_LARGE");

  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("TOO_LARGE");
    }
    chunks.push(value);
  }

  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
