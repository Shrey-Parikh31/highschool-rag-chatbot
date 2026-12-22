-- Accounts and saved conversations.
--
-- Identity here is Google's `sub`, never an email. An email is a display
-- detail that people change; `sub` is the stable id for one Google account,
-- and critically it is a value the server read out of a verified token rather
-- than one the browser asked for. The demo email sign-in therefore gets no row
-- in this database at all: nothing about it is verified, so keying on it would
-- let anyone type a classmate's address and read their conversations.

create table if not exists users (
  id             bigserial primary key,
  google_sub     text        not null unique,
  email          text        not null,
  name           text        not null,
  -- OBSERVED, never consulted. What this account was last served as, so staff
  -- accounts can be listed. Access is decided per request in api/_auth.js from
  -- STAFF_EMAILS, which stays the single authority; a role stored in a row the
  -- app also writes is a second source of truth waiting to disagree.
  last_seen_role text        not null default 'student'
                 check (last_seen_role in ('student', 'teacher')),
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now()
);

create table if not exists conversations (
  id         bigserial   primary key,
  user_id    bigint      not null references users (id) on delete cascade,
  subject_id text        not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The one query that runs on every chat open: this user's latest conversation
-- in this subject.
create index if not exists conversations_recent
  on conversations (user_id, subject_id, updated_at desc);

create table if not exists messages (
  id              bigserial   primary key,
  conversation_id bigint      not null references conversations (id) on delete cascade,
  sender          text        not null check (sender in ('user', 'bot')),
  body            text        not null,
  -- Which documents the answer cited. Kept so a reopened conversation still
  -- shows its citations instead of silently losing them.
  sources         jsonb       not null default '[]'::jsonb,
  created_at      timestamptz not null default now()
);

create index if not exists messages_in_order
  on messages (conversation_id, created_at, id);
