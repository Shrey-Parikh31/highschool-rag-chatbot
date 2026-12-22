// Saved conversations.
//
// Two things have to be true before anything is stored: the school has a
// database, and the person is signed in with Google so the rows have an owner
// the browser cannot claim to be. Neither one is an error when absent. Both
// answer 200 with enabled:false, and the UI falls back to sessionStorage
// exactly as it did before this endpoint existed.
//
// Guests and the demo email sign-in never get rows. Nothing about them is
// verified, so keying on what they typed would let anyone enter a classmate's
// address and read their chats.
import { json, readBody } from "./_http.js";
import { identify, verifyRole } from "./_auth.js";
import { isSubject } from "./_data.js";
import { dbEnabled, upsertUser, loadConversation, listConversations, appendTurn, deleteConversation } from "./_db.js";

// Postgres bigint, as a string, because JSON numbers lose precision past 2^53.
const isRowId = (v) => typeof v === "string" && /^[1-9][0-9]{0,18}$/.test(v);

const off = (res, reason) => json(res, 200, { enabled: false, reason });

export default async function handler(req, res) {
  if (!dbEnabled()) return off(res, "no-database");

  const who = await identify(req);
  if (!who) return off(res, "not-signed-in");

  const url = new URL(req.url, "http://localhost");

  let body = {};
  if (req.method === "POST") {
    try {
      body = await readBody(req);
    } catch {
      return json(res, 400, { error: "Malformed JSON body." });
    }
  }

  const subjectId = body.subjectId ?? url.searchParams.get("subjectId");
  if (req.method !== "DELETE" && !isSubject(subjectId)) {
    return json(res, 400, { error: "Unknown subject." });
  }

  try {
    // The account row, created on first sight. last_seen_role is written here
    // so staff accounts can be listed later; it is never read back to decide
    // access, which stays with STAFF_EMAILS on every single request.
    const userId = await upsertUser(who, await verifyRole(req));

    if (req.method === "GET") {
      const wanted = url.searchParams.get("id");
      if (wanted && !isRowId(wanted)) return json(res, 400, { error: "Bad conversation id." });
      const [conversation, earlier] = await Promise.all([
        loadConversation(userId, subjectId, wanted || null),
        listConversations(userId, subjectId),
      ]);
      return json(res, 200, { enabled: true, conversation, earlier });
    }

    if (req.method === "POST") {
      const turns = Array.isArray(body.turns) ? body.turns.filter((t) => t && typeof t.text === "string" && t.text.trim()) : [];
      if (!turns.length) return json(res, 400, { error: "Nothing to save." });
      if (turns.length > 10) return json(res, 400, { error: "Too many turns in one save." });
      const { conversationId } = body;
      if (conversationId != null && !isRowId(conversationId)) {
        return json(res, 400, { error: "Bad conversation id." });
      }
      // An id belonging to someone else quietly starts a new conversation
      // instead of writing into theirs: see SQL.touchConversation.
      const id = await appendTurn(userId, subjectId, conversationId ?? null, turns);
      return json(res, 200, { enabled: true, conversationId: id });
    }

    if (req.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (!isRowId(id)) return json(res, 400, { error: "Bad conversation id." });
      const removed = await deleteConversation(userId, id);
      // Not this user's conversation reads as "already gone", which is also
      // what it should look like: it was never theirs to see.
      return json(res, 200, { enabled: true, removed });
    }

    return json(res, 405, { error: "Method not allowed" });
  } catch (err) {
    // A database that is down must not take the assistant down with it: the
    // client treats any failure here as "history is unavailable" and carries on
    // with sessionStorage.
    console.error("[chats]", err.message);
    return json(res, 503, { error: "Saved conversations are unavailable right now." });
  }
}
