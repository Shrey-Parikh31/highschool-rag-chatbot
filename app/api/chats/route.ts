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
import { identify, verifyRole } from "@/lib/auth";
import { isSubject } from "@/lib/data";
import { json } from "@/lib/http";
import {
  dbEnabled,
  upsertUser,
  loadConversation,
  listConversations,
  appendTurn,
  deleteConversation,
} from "@/lib/db";
import type { Identity, Message } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Postgres bigint, as a string, because JSON numbers lose precision past 2^53.
const isRowId = (v: unknown): v is string => typeof v === "string" && /^[1-9][0-9]{0,18}$/.test(v);

const off = (reason: string) => json(200, { enabled: false, reason });

/** Both preconditions, resolved once per request. */
async function ready(req: Request): Promise<{ who: Identity } | Response> {
  if (!dbEnabled()) return off("no-database");
  const who = await identify(req);
  if (!who) return off("not-signed-in");
  return { who };
}

/** A database that is down must not take the assistant down with it: the client
 *  treats any failure here as "history is unavailable" and carries on with
 *  sessionStorage. */
function unavailable(err: unknown): Response {
  console.error("[chats]", (err as Error).message);
  return json(503, { error: "Saved conversations are unavailable right now." });
}

/** The account row, created on first sight. last_seen_role is written here so
 *  staff accounts can be listed later; it is never read back to decide access,
 *  which stays with STAFF_EMAILS on every single request. */
const accountFor = async (req: Request, who: Identity) => upsertUser(who, await verifyRole(req));

export async function GET(req: Request): Promise<Response> {
  const gate = await ready(req);
  if (gate instanceof Response) return gate;

  const params = new URL(req.url).searchParams;
  const subjectId = params.get("subjectId");
  if (!isSubject(subjectId)) return json(400, { error: "Unknown subject." });

  const wanted = params.get("id");
  if (wanted && !isRowId(wanted)) return json(400, { error: "Bad conversation id." });

  try {
    const userId = await accountFor(req, gate.who);
    const [conversation, earlier] = await Promise.all([
      loadConversation(userId, subjectId, wanted || null),
      listConversations(userId, subjectId),
    ]);
    return json(200, { enabled: true, conversation, earlier });
  } catch (err) {
    return unavailable(err);
  }
}

export async function POST(req: Request): Promise<Response> {
  const gate = await ready(req);
  if (gate instanceof Response) return gate;

  let body: { subjectId?: unknown; conversationId?: unknown; turns?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Malformed JSON body." });
  }

  if (!isSubject(body.subjectId)) return json(400, { error: "Unknown subject." });

  const turns = (Array.isArray(body.turns) ? body.turns : []).filter(
    (t): t is Message => Boolean(t) && typeof t.text === "string" && t.text.trim() !== ""
  );
  if (!turns.length) return json(400, { error: "Nothing to save." });
  if (turns.length > 10) return json(400, { error: "Too many turns in one save." });

  const { conversationId } = body;
  if (conversationId != null && !isRowId(conversationId)) {
    return json(400, { error: "Bad conversation id." });
  }

  try {
    const userId = await accountFor(req, gate.who);
    // An id belonging to someone else quietly starts a new conversation instead
    // of writing into theirs: see SQL.touchConversation.
    const id = await appendTurn(userId, body.subjectId, (conversationId as string) ?? null, turns);
    return json(200, { enabled: true, conversationId: id });
  } catch (err) {
    return unavailable(err);
  }
}

export async function DELETE(req: Request): Promise<Response> {
  const gate = await ready(req);
  if (gate instanceof Response) return gate;

  const id = new URL(req.url).searchParams.get("id");
  if (!isRowId(id)) return json(400, { error: "Bad conversation id." });

  try {
    const userId = await accountFor(req, gate.who);
    const removed = await deleteConversation(userId, id);
    // Not this user's conversation reads as "already gone", which is also what
    // it should look like: it was never theirs to see.
    return json(200, { enabled: true, removed });
  } catch (err) {
    return unavailable(err);
  }
}
