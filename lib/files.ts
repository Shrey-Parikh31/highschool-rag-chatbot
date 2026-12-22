// Checks on an uploaded file, kept out of the route handlers.
//
// Next validates the exports of a route.ts and rejects anything that is not a
// method handler or a known config field, so a helper worth testing cannot live
// beside the handler that uses it.

const ALLOWED: Record<string, string> = {
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/html": "html",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

/** Object.hasOwn, not ALLOWED[type]: inherited keys such as "constructor" are
 *  truthy and would otherwise pass as a file type. */
export const isAllowedType = (type: unknown): boolean =>
  typeof type === "string" && Object.hasOwn(ALLOWED, type);

/** How many pages a PDF claims, cheaply, without parsing it properly. */
export function countPdfPages(buf: Uint8Array): number {
  // shortcut: counts /Type /Page occurrences rather than walking the page tree.
  // Over-counts a PDF that mentions the token elsewhere, which fails safe: it
  // refuses a file rather than billing for one. Use a real parser if a valid
  // worksheet is ever rejected.
  const text = new TextDecoder("latin1").decode(buf);
  const matches = text.match(/\/Type\s*\/Page[^s]/g);
  return matches ? matches.length : 1;
}

/**
 * A document name from the client is only honoured if it sits inside the store
 * it claims to be in. Otherwise a crafted name could delete documents from
 * another subject, or anything else on the API key.
 */
export const ownsDocument = (store: string | null, name: string): boolean =>
  Boolean(store) && name.startsWith(`${store}/documents/`) && !name.includes("..");
