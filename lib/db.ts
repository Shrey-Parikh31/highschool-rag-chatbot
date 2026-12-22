// Accounts and saved conversations, in Postgres.
//
// Optional on purpose: with no DATABASE_URL the app behaves exactly as it did
// before, keeping transcripts in sessionStorage. A school that has not set a
// database up should get a working study assistant, not an error page.
//
// Every statement that touches a conversation or a message is scoped by
// user_id, including the ones that look a conversation up by its own id. The
// id comes from the client, so without that scope a student could read someone
// else's chat by guessing a number. The SQL is exported rather than inlined so
// that invariant can be asserted in the tests.
import pg from "pg";
import type { ConversationSummary, Identity, Message, Role, SavedConversation } from "./types";

export const dbEnabled = (): boolean => Boolean(process.env.DATABASE_URL);

let pool: pg.Pool | null = null;
function db(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      // One connection per warm instance. Postgres counts connections, and a
      // function that scales out will happily open hundreds.
      max: 1,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
    });
    // Without a handler, a dropped idle connection takes the whole process down.
    pool.on("error", () => {});
  }
  return pool;
}

export const SQL = {
  // An account is created on first sign-in and updated on every later one, so
  // a changed display name or school email follows along.
  upsertUser: `
    insert into users (google_sub, email, name, last_seen_role)
         values ($1, $2, $3, $4)
    on conflict (google_sub) do update
            set email = excluded.email,
                name = excluded.name,
                last_seen_role = excluded.last_seen_role,
                last_seen_at = now()
      returning id`,

  latestConversation: `
    select id from conversations
     where user_id = $1 and subject_id = $2
     order by updated_at desc
     limit 1`,

  listConversations: `
    select c.id,
           c.updated_at,
           (select count(*) from messages m where m.conversation_id = c.id) as message_count,
           (select m.body from messages m
             where m.conversation_id = c.id and m.sender = 'user'
             order by m.created_at, m.id limit 1) as opener
      from conversations c
     where c.user_id = $1 and c.subject_id = $2
     order by c.updated_at desc
     limit 20`,

  // Joined to conversations so the user_id scope applies: $2 is a number the
  // browser supplied, and on its own it would address anybody's conversation.
  messages: `
    select m.sender, m.body, m.sources
      from messages m
      join conversations c on c.id = m.conversation_id
     where c.user_id = $1 and m.conversation_id = $2
     order by m.created_at, m.id`,

  newConversation: `
    insert into conversations (user_id, subject_id) values ($1, $2) returning id`,

  // Returns nothing for a conversation this user does not own, which is how
  // appendTurn tells "not yours" from "not found" without a second query.
  touchConversation: `
    update conversations set updated_at = now()
     where id = $2 and user_id = $1 and subject_id = $3
     returning id`,

  addMessage: `
    insert into messages (conversation_id, sender, body, sources)
         values ($1, $2, $3, $4::jsonb)`,

  deleteConversation: `
    delete from conversations where id = $2 and user_id = $1 returning id`,
} as const;

/** The row id for a verified Google identity, creating the account if new. */
export async function upsertUser({ sub, email, name }: Identity, role: Role): Promise<string> {
  const { rows } = await db().query<{ id: string }>(SQL.upsertUser, [
    sub,
    email || "",
    name || "Student",
    role === "teacher" ? "teacher" : "student",
  ]);
  return rows[0]!.id;
}

/** Conversations for one subject, newest first, for an "earlier chats" list. */
export async function listConversations(userId: string, subjectId: string): Promise<ConversationSummary[]> {
  const { rows } = await db().query<{
    id: string;
    updated_at: Date;
    message_count: string;
    opener: string | null;
  }>(SQL.listConversations, [userId, subjectId]);
  return rows.map((r) => ({
    id: String(r.id),
    updatedAt: new Date(r.updated_at).toISOString(),
    messageCount: Number(r.message_count),
    opener: r.opener || "",
  }));
}

/**
 * One conversation's messages, in the shape the UI already uses.
 * @param conversationId null for "whichever this user had open last".
 */
export async function loadConversation(
  userId: string,
  subjectId: string,
  conversationId: string | null = null
): Promise<SavedConversation | null> {
  let id = conversationId;
  if (!id) {
    const { rows } = await db().query<{ id: string }>(SQL.latestConversation, [userId, subjectId]);
    if (!rows.length) return null;
    id = rows[0]!.id;
  }
  const { rows } = await db().query<{ sender: string; body: string; sources: unknown }>(SQL.messages, [userId, id]);
  if (!rows.length) return null;
  return {
    id: String(id),
    messages: rows.map((r): Message => ({
      from: r.sender === "user" ? "user" : "bot",
      text: r.body,
      ...(Array.isArray(r.sources) && r.sources.length ? { sources: r.sources as string[] } : {}),
    })),
  };
}

/**
 * Append a question and its answer, starting a conversation if needed.
 * One transaction: a question stored without its answer would reopen as a
 * conversation that appears to have been ignored.
 *
 * @returns the conversation id, new or reused.
 */
export async function appendTurn(
  userId: string,
  subjectId: string,
  conversationId: string | null,
  turns: Message[]
): Promise<string> {
  const client = await db().connect();
  try {
    await client.query("begin");

    let id: string | null = null;
    if (conversationId) {
      // Silently starts a new conversation when the id is not this user's,
      // rather than writing into somebody else's.
      const { rows } = await client.query<{ id: string }>(SQL.touchConversation, [userId, conversationId, subjectId]);
      id = rows[0]?.id ?? null;
    }
    if (!id) {
      const { rows } = await client.query<{ id: string }>(SQL.newConversation, [userId, subjectId]);
      id = rows[0]!.id;
    }

    for (const t of turns) {
      await client.query(SQL.addMessage, [
        id,
        t.from === "user" ? "user" : "bot",
        String(t.text ?? "").slice(0, 8000),
        JSON.stringify(Array.isArray(t.sources) ? t.sources.slice(0, 20) : []),
      ]);
    }

    await client.query("commit");
    return String(id);
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Forget one conversation. Not this user's means nothing happens. */
export async function deleteConversation(userId: string, conversationId: string): Promise<boolean> {
  const { rows } = await db().query(SQL.deleteConversation, [userId, conversationId]);
  return rows.length > 0;
}
