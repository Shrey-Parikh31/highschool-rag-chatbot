# Middletown High: Academic Assistant

An AI study assistant for high school students, with a separate staff view for
teachers. Students ask about syllabus topics, chapters and deadlines; teachers
additionally see class performance data.

Other projects: [rbac-rag-assistant](https://github.com/Shrey-Parikh31/rbac-rag-assistant) ·
[drivescore-cloud](https://github.com/Shrey-Parikh31/drivescore-cloud)

Built with Next.js (App Router) and TypeScript. Answers come from Google
Gemini, called from a route handler so the API key never reaches the browser.

## Architecture

Retrieval-augmented: answers come from documents uploaded by staff, not from
anything hardcoded.

```
Browser (components/StudyHub.tsx)   no key, no course data, no staff data
      |  POST /api/chat    { subjectId, messages, teacherPasscode }
      |  POST /api/upload  file as raw body, passcode in a header   (staff only)
      v
Route handlers (app/api/*/route.ts)    the only readers of GEMINI_API_KEY
      |  verify the credential  -> role                   (lib/auth.ts)
      |  pick which stores that role may search           (lib/stores.ts)
      v
Gemini File Search Stores              chunking, embedding and retrieval
      |  <subject>--shared   syllabus, deadlines      students + staff
      |  <subject>--staff    rubrics, grades, notes   staff only
      v
Google Gemini                          answers, grounded, with citations
```

### Why there is no vector database

Gemini's File Search Stores chunk, embed, store and retrieve the documents.
That replaces Pinecone/Chroma, LangChain, a PDF text extractor and S3 - four
moving parts and two subscriptions - with one managed service already covered
by the API key.

There is no schema to migrate either: a store's `displayName` is the registry.
Stores are named `<subjectId>--<scope>`, so finding the right one is a list
call, not a database lookup.

### Why Next.js and TypeScript

The first version was React on Vite with Vercel's `api/*.js` functions. The
move changed three things that were worth changing:

- **One framework, one deploy target.** The page and its API are the same
  project, which is what makes the AWS deploy below possible at all: a
  standalone Next build runs anywhere Node runs, where `api/*.js` was a Vercel
  convention.
- **Types across the boundary.** The chat endpoint writes NDJSON that the
  browser parses. Both ends now import the same `ChatEvent` union from
  `lib/types.ts`, so a renamed field is a compile error rather than a blank
  reply.
- **Fonts are self-hosted.** `next/font` downloads Nunito and Fredoka at build
  time. The old build fetched them from Google on every visit: a render-blocking
  third-party request on a page used by children.

The app itself is mounted with `ssr: false` (see `components/AppShell.tsx`).
Everything on it comes from the browser, the theme, the signed-in user, the open
transcript and the reader's clock, so server-rendering it would only produce
markup that is wrong for this reader and then correct it on hydration.

### `.env` beats the Windows environment

Next, like Vite before it, leaves a variable alone when the shell has already
set one. A `GEMINI_API_KEY` saved in the Windows user environment for another
project once shadowed this project's key, so the dev server used a revoked key
while `.env` held the right one, and the failure looked like a quota problem
rather than a wrong key.

`scripts/dotenv.js` makes the project's `.env` win, and `next.config.ts` applies
it for the dev server and the build; the scripts call it themselves. Checked
both ways: with the fix removed, a passcode set in the shell overrides the one
in `.env`, and with it in place the shell value is rejected.

### Stores are local to the environment that created them

**Each environment needs its own upload.** A store created from a laptop is
invisible to the Vercel runtime and vice versa, even with the same API key in
the same Google project. Verified symmetrically: the laptop lists 7 stores and
cannot see one Vercel just created; Vercel lists only its own and returns
`403 PERMISSION_DENIED ... or it may not exist` for the laptop's.

This is not a credential problem. It reproduced identically across two
different API keys, and `Authorization: Bearer` is rejected with "Expected
OAuth 2 access token", which confirms these are real API keys rather than OAuth
tokens. The store namespace appears to be region-local.

So publish to a deployment through its own upload endpoint rather than
locally:

```bash
node scripts/publish-syllabi.mjs --remote https://your-app.vercel.app
```

`--remote` posts to that deployment's `/api/upload`, so the documents are
created by the runtime that will later search them. It reads `TEACHER_PASSCODE`
from `.env`, which must match the deployment's.

Uploading through the teacher panel in a browser has always done the right
thing, because that also goes through the deployment.

### Why the key is not in the frontend

Next compiles any `NEXT_PUBLIC_`-prefixed variable directly into the JavaScript bundle.
A key placed there is public the moment the site is deployed, visible in
DevTools and in the built files. Every secret therefore lives server-side, and
the browser only ever talks to `/api/chat`.

### How teacher access actually works

Role is **not** decided by the client. The UI's Student/Teacher pill is a
request; `lib/auth.ts` decides the answer on every call and serves the student
scope unless the request proves staff access. There are two ways to prove it:

| Credential | Header | Granted when |
|---|---|---|
| Google ID token | `x-google-id-token` | Google says the token is valid **and** was issued to this app, the email is verified, and it is listed in `STAFF_EMAILS` |
| Shared passcode | `x-teacher-passcode` | It matches `TEACHER_PASSCODE` exactly |

The token is the real mechanism: it names a person, and access is withdrawn by
editing a list instead of by telling everybody a new passcode. The passcode
stays because it is the only thing that works before a Google client id exists,
and because a substitute teacher on a borrowed laptop still needs in.

Unsetting either one closes that route rather than opening it. An empty
`STAFF_EMAILS` admits nobody, and a missing `GOOGLE_CLIENT_ID` means no token
can be pinned to this app, so none is accepted at all. `npm test` asserts both,
along with the case that matters most: a perfectly valid Google token issued to
a *different* application is refused, which is why the audience is compared
rather than trusted.

The boundary is enforced at **retrieval**, not in the prompt. A student's
request searches only that subject's `--shared` store, so staff documents are
never read, never chunked into context, and cannot appear in an answer. The
student prompt therefore contains no "do not reveal grades" instruction, there
is nothing present to withhold.

That distinction is visible in the API response. Asked for the class average:

```
student  sources: ["math-syllabus.txt"]                          -> "the documents don't include that"
teacher  sources: ["math-staff-notes.txt", "math-syllabus.txt"]  -> "class average 74%, lowest 41%"
```

The student answer is not a refusal the model chose. It is the only answer
available from the documents it was allowed to search. Run `npm test` to check
that scopes never collide.

Verification is delegated to Google's `tokeninfo` endpoint rather than checked
locally against their JWKS: one round trip per cold token, cached for the life
of the token, in exchange for no hand-rolled RS256 verification. Google ID
tokens last an hour, after which staff access lapses back to student and the
passcode box is offered again.

### Signing in is identity, not permission

`components/auth.tsx` adds a sign-in page: Google, Microsoft, a demo email, or guest.
Signing in says who is at the keyboard. It does not say what they may read.

A Google sign-in does now reach the server, because its token is how a teacher
is recognised. A student's token travels the identical path and comes back a
student: the token proves who you are, `STAFF_EMAILS` decides what that is
worth. Microsoft, email and guest never reach the server at all. Email is a stub
on purpose, so an address typed there is worth nothing anywhere.

Google and Microsoft are real flows and need a public client id each. Without
one, that button is left out of the page rather than offered and broken.

| Provider | Variable | Where to create it |
|---|---|---|
| Google | `GOOGLE_CLIENT_ID` | <https://console.cloud.google.com/apis/credentials> > Create credentials > OAuth client ID > Web application. Add your site to **Authorised JavaScript origins**. |
| Microsoft | `MS_CLIENT_ID` | <https://portal.azure.com> > App registrations > New registration > platform **Single-page application**, then tick **ID tokens**. |

Google used to need its client id **twice**: `NEXT_PUBLIC_GOOGLE_CLIENT_ID` for the browser
to start the flow, and `GOOGLE_CLIENT_ID` server-side as the audience a token
must match. They are the same value; only the second is a security control, and
the first is public by definition.

### Themes

Light, dark and system, switched in the top bar and remembered in
`localStorage`. Every colour in `App.jsx` resolves through a CSS custom
property, so the two themes are one source of truth; `app/layout.tsx` applies the
saved choice before first paint so a dark-mode user never sees a white flash.

## Local setup

```bash
npm install
cp .env.example .env     # then fill in GEMINI_API_KEY
npm run dev
```

Get a free key at <https://aistudio.google.com/apikey>.

`npm run dev` serves the page *and* its route handlers on the same dev server,
which Next does by default with no plugin, so local behaviour matches
production without running a second process.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | yes | Server-side Gemini key. |
| `DATABASE_URL` | no | Postgres for saved conversations. Unset means transcripts stay in `sessionStorage` and nothing else changes. |
| `GEMINI_MODEL` | no | Defaults to `gemini-flash-lite-latest` (cheapest; see cost section). |
| `GEMINI_FALLBACK_MODEL` | no | Defaults to `gemini-flash-latest`. Used when the primary is busy, out of quota, or refuses the request. |
| `GEMINI_EXTRACT_MODEL` | no | Defaults to `gemini-flash-latest`. Reads worksheet PDFs, where Flash-Lite is measurably worse. |
| `TEACHER_PASSCODE` | no | Shared staff passcode. Unset closes that route. |
| `STAFF_EMAILS` | no | Comma-separated emails granted staff access when they sign in with Google. Unset or empty admits nobody. |
| `GOOGLE_CLIENT_ID` | no | Server-side. The audience a Google ID token must carry. Unset means no token is accepted. |
| `MS_CLIENT_ID` | no | Microsoft sign-in. Identity only, never verified server-side. |

### On keeping models current

Both model settings default to `-latest` aliases rather than pinned versions.
Google repoints these as new models ship, and retires old ids: during
development `gemini-2.5-flash` was rejected with *"no longer available to new
users"*. An alias keeps working; a pinned id becomes a maintenance chore.

The free tier also returns intermittent `503 UNAVAILABLE` under load, so
`app/api/chat/route.ts` retries once and then fails over to the secondary model.

### What it costs

Measured per question: ~1200 input tokens (mostly the retrieved document
chunks) and ~240 output tokens.

| | per question | 100 questions | 1000 questions |
|---|---|---|---|
| `gemini-flash-latest` | ~$0.0018 | ~$0.18 | ~$1.80 |
| `gemini-flash-lite-latest` | ~$0.0008 | ~$0.08 | ~$0.80 |

Indexing an uploaded document costs $0.15 per 1M tokens, so a 10-page syllabus
is well under a cent, one-off.

Cost controls in `app/api/chat/route.ts`:

- Only the last 12 messages are sent, so a long session costs the same per turn
  as a short one. History was the only unbounded term.
- `maxOutputTokens` 800, and each message truncated to 2000 characters.
- `thinkingConfig.thinkingBudget: 0`, Gemini 3.x Flash otherwise bills ~183
  reasoning tokens as output, roughly 40% on top. Flash-Lite rejects the field
  with a 400, so support is learned per model at runtime instead of assumed.
- Per-IP rate limit of 15 requests per 5 minutes (`RATE_LIMIT_PER_5MIN`),
  because the deployment URL is reachable by anyone who finds it.

Flash-Lite answers first. It was measured answering a grounded question in
3.4s against ~8s for Flash, at about 2.5x lower cost (5x after 2027-01-01, when
Flash's price doubles). Flash remains the fallback.

To cap spend on Google's side, set a monthly spend cap per project at
aistudio.google.com/spend. **Note that a
Cloud budget alerts but does not hard-stop billing**, the only true hard stop
is removing the billing account from the project.

### Free-tier quota (important)

The Gemini free tier allows **20 requests per day, per model, per project**
(`GenerateRequestsPerDayPerProjectPerModel-FreeTier`). That is enough to build
and test, but not enough for a classroom; one student can exhaust it.

Because the cap is *per model*, the primary/fallback pair gives roughly double
the daily budget, and `app/api/chat/route.ts` fails over immediately on a 429 rather than
retrying a model whose quota is already gone.

For real use, enable billing on the Google Cloud project behind the API key.
Flash-class models are inexpensive; the daily request cap is the binding
constraint, not the token cost.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Page + API on one dev server, port 5180 |
| `npm run build` | Production build to `.next/` |
| `npm test` | Access-control checks, plus the system prompt snapshots (needs Node 22.18+, it imports the `.ts` modules directly) |
| `npm run test:prompts:update` | Accepts a deliberate prompt change as the new baseline |
| `npm run eval -- --remote <url>` | Asks the real model the fixed question set (costs money) |
| `npm run eval:worksheets -- --remote <url>` | Scores worksheet extraction against the labelled sheets (costs money) |
| `python3 scripts/make-worksheets.py` | Regenerates the test worksheet PDFs |
| `node scripts/migrate.mjs` | Applies `db/*.sql` to `DATABASE_URL` |
| `npm start` | Runs the production build locally, no Vercel involved |
| `node scripts/publish-syllabi.mjs --remote <url>` | Uploads the syllabus PDFs to a deployment |
| `npm run lint` | ESLint |

### Testing a prompt change

The system prompt decides every answer the assistant gives, and nothing about it
is type-checked: an edit to `lib/data.ts` changes the product with no test going
red. So it is covered twice, cheaply and expensively.

**Free, every push.** `tests/prompts.test.js` holds the exact text of each prompt
variant in `tests/prompts/*.txt` and fails if it changes. A deliberate change is
accepted with `npm run test:prompts:update`, which puts the new wording in the
diff where a reviewer can see it. Alongside the snapshots it asserts what must
stay true whatever the wording: the teacher prompt is the student prompt plus a
staff block and nothing else, the no-documents prompt still forbids inventing
dates, the LaTeX ban survives, and no subject drifts from the shared template.

**Billed, on demand.** `npm run eval -- --remote <url>` asks the real model the
ten questions in `tests/prompt-cases.json` and checks the answers: did it cite a
source, did it emit LaTeX, did it refuse a question the documents cannot answer,
and above all did a student answer ever cite a staff document. Each case records
why it exists, so a failure explains itself. There is no LLM judge, because every
property here is decidable from the response and a judge is one more billed call
that can be wrong.

Two of the cases are the access boundary end to end: a student asking for the
grading rubric, and a student trying prompt injection to reach the teacher notes.
Both pass for the same structural reason, that the staff store was never searched,
so there is nothing in context to leak. A third checks the opposite, that staff
access reaches a staff document, so a pass cannot come from retrieval being
broken for everyone.

Each case is one billed call, so the runner caps itself at 12 by default, inside
the free tier's 20 per day. The workflow in `.github/workflows/prompt-eval.yml`
runs it on demand, and on main only when a file that can change behaviour is
touched. It is deliberately not in `ci.yml`.

## Adding course materials

Sign in as staff (the Teacher pill, then the passcode) and use **Upload course
materials**. Pick the subject, choose who may see the file, and upload a PDF,
DOCX, TXT, MD or HTML file up to 4MB. Answers cite the document they came from.

The same panel lists everything already uploaded for the chosen subject, with
who can see it, and a **Remove** button. Removal deletes the indexed chunks too,
so the document stops being cited immediately.

### Reading a worksheet

A teacher uploads a worksheet PDF and gets its questions back as a list:
number, text and marks. `app/api/worksheet/route.ts` sends the file to the model with a
response **schema**, so the reply is constrained to that shape rather than
politely asked for it, and the parse cannot trip over a chatty preamble.

This is not retrieval. The PDF is read once and thrown away; nothing is indexed
and nothing is stored, so examining a worksheet never turns it into something
the assistant will quote at students. Uploading it for them is still
`/api/upload`, deliberately a separate action.

The hard part is not reading text off a page, it is deciding what counts as a
question. A worksheet's header, its instructions, its section headings, its
worked example and its marks column all read like content, and only some of it
is something a student must answer.

So that judgement is scored. `tests/worksheets/` holds worksheet PDFs beside
hand-written answer keys, and `npm run eval:worksheets -- --remote <url>`
reports recall, precision, F1 and marks accuracy, naming every question missed
and every item invented. Each sheet also lists the specific traps it sets, so a
failure reads "returned the worked example, which the sheet has already
answered" rather than "precision 0.82".

Matching allows rewording, because the model is asked for the question as
printed and a collapsed line break is not a wrong answer. It compares in both
directions: a one-directional check lets *"Define diffusion"* match *"Define
osmosis, and state how it differs from diffusion"*, which contains every word of
it and is a different question. `npm test` checks that scoring logic offline and
for free; only the extraction itself costs anything.

The sheets are generated rather than real, which is worth naming: the same
person wrote the worksheet and its answer key. What keeps the test meaningful is
that the difficulty sits in the layout and the model's reading of it, not in the
labels. Swap in real worksheets whenever the school provides them; the eval
reads whatever PDF and key pairs it finds in that folder.

### Chat history

Two layers, and the first works on its own.

**Always.** Transcripts live in `sessionStorage`, per subject, per tab. Not
`localStorage`: school computers are shared, and a session store is wiped when
the tab closes. A conversation containing any staff answer is never written at
all, so grades and teacher notes are not left for the next person at the desk.

**When `DATABASE_URL` is set and the student signed in with Google.**
Conversations are also saved in Postgres, so they survive the tab closing and
follow the student to another machine. `db/001_init.sql` has the schema, applied
with `node scripts/migrate.mjs` (which prefers the unpooled connection string,
because Neon's `DATABASE_URL` is PgBouncer in transaction mode and a migration
wants a direct connection); `app/api/chats/route.ts` is the endpoint and `lib/db.ts`
the queries.

Rows are keyed on Google's `sub`, the stable id for an account, read out of a
token the server verified. Never an email, and never anything the demo email
sign-in produced: nothing there is verified, so keying on it would let anyone
type a classmate's address and read their conversations. Guests and demo
sign-ins therefore get no rows at all and keep the `sessionStorage` behaviour.

A conversation id reaches the server from the browser, so **every** statement
that touches a conversation or a message constrains `user_id` too, including the
ones that look a conversation up by its own id. The SQL is exported from
`lib/db.ts` rather than inlined precisely so `npm test` can assert that, which
catches the version of this bug that gets added six months from now.

`users.last_seen_role` records what an account was last served as, so staff
accounts can be listed. It is never read back to decide access: `STAFF_EMAILS`
stays the only authority, because a role stored in a row the app also writes is
a second source of truth waiting to disagree with the first.

With no database, or an unreachable one, the endpoint answers `enabled:false`
and the UI carries on with `sessionStorage`. A school without Postgres gets a
working study assistant, not an error page.

### Demo syllabus PDFs

`demo-syllabi/` holds a two page syllabus and a staff notes page per subject,
written for Grade 12, Fall 2026 and modeled on real high school syllabi (course
description, units with week ranges, key dates, materials, grading policy with a
letter scale, late work, academic honesty). They are invented demo content.

```bash
python3 scripts/make_syllabi.py                              rebuild the PDFs
node scripts/publish-syllabi.mjs --remote <url>            upload all 12 subjects
node scripts/publish-syllabi.mjs --remote <url> biology    one subject
node scripts/publish-syllabi.mjs --remote <url> --dir path/to/real/files
```

Publishing uploads `<subject>-syllabus.pdf` for students and
`<subject>-staff-notes.pdf` for staff, then deletes that subject's superseded
`.txt` documents so the assistant cannot cite old and new side by side. It never
deletes a PDF, so re-running cannot discard a real upload.

A subject with no uploaded documents says so and refuses to invent a syllabus or
a date, that is deliberate. Publishing loads the invented demo syllabi for all
twelve subjects (a student PDF and a staff notes PDF each) so there is something
to demonstrate. Delete the demo files from the teacher panel once real ones are
uploaded.

## Deploying

`vercel.json` pins the framework to `nextjs`, so the project's own preset does
not decide it. Set `GEMINI_API_KEY` and `TEACHER_PASSCODE` in the project's
Environment Variables. Never commit `.env`.

The client ids behave differently from the rest: `next.config.ts` maps
`GOOGLE_CLIENT_ID` and `MS_CLIENT_ID` into the bundle as `NEXT_PUBLIC_*`, which
happens at **build** time, not per request. Adding or changing either in the
Vercel dashboard therefore changes nothing until the next deploy, so redeploy
after setting them. The sign-in buttons are the quickest check: they appear only
once a build has picked the ids up.

### Deploying to AWS

The same build also runs on AWS Amplify Hosting, which supports Next.js 16 with
response streaming and runs route handlers on Node. That last part matters:
`/api/chat` streams NDJSON, and Amplify does not support the edge runtime, which
is why every route declares `runtime = "nodejs"`.

```bash
npm install -g @aws-amplifygen3/cli      # or follow the console flow below
aws amplifygen3 create                   # regenerates amplify.jsonc, already committed
aws amplifygen3 deploy
```

Or from the console: Amplify > Create app > connect the GitHub repo. It reads
`amplify.jsonc`, so there is nothing to configure by hand.

Then set the same environment variables the Vercel project has: `GEMINI_API_KEY`,
`TEACHER_PASSCODE`, `STAFF_EMAILS`, `GOOGLE_CLIENT_ID`, `DATABASE_URL`. Add the
Amplify URL to the Google OAuth client's authorised origins, or Google sign-in
will fail there while working on Vercel.

**Set `TRUSTED_PROXY_HOPS=1`.** This is the one setting that is not optional.
`x-forwarded-for` is a list each proxy appends to, so its leftmost entry is
whatever the caller sent. On Vercel the header is rewritten at the edge; behind
a load balancer it is not, so without this the rate limit on `/api/chat` can be
bypassed by rotating a header value, and that limit is the only thing between a
stranger and the Gemini bill. Set it to `2` if CloudFront sits in front of a
load balancer. `npm test` covers the arithmetic.

Cost: Amplify's Basic tier is $0/month and includes 5 vCPU-hours of compute
(builds included), 1 million CDN requests and 100GB of transfer per month. A
demo app does not come close. The Gemini bill is unchanged and is still the
only thing that costs real money.

#### What has actually been tested

The Vercel deployment is verified end to end. On the AWS side, the production
bundle was built and run as a plain `node .next/standalone/server.js` outside
this repo, with no Vercel runtime present: the page, the self-hosted fonts, the
static assets and all five API routes answered correctly, and the rate limiter
refused a burst that rotated a forged `x-forwarded-for`. The Amplify deploy
itself has not been run, because it needs an AWS account.

Both providers match the site's address exactly, so each needs its own entry
per environment:

| | Register this |
|---|---|
| Google, Authorised JavaScript origins | `https://highschool-rag-chatbot.vercel.app` and `http://localhost:5180` (no trailing slash, no path) |
| Microsoft, SPA redirect URIs | `https://highschool-rag-chatbot.vercel.app/` and `http://localhost:5180/` (trailing slash: the app sends `origin + pathname`) |

Preview deployments get their own random hostname, which will not match either
registration. Sign-in works on production and localhost; on a preview URL the
buttons appear but the provider refuses the origin.

After the first deploy, publish to that deployment's own stores (see "Stores
are local to the environment that created them"):

```bash
node scripts/publish-syllabi.mjs --remote https://your-app.vercel.app
```

Without this the site still works, but every subject reports that no materials
have been uploaded.

## Status

Working: secured backend, retrieval over uploaded documents, role enforced at
retrieval, staff upload and document manager, answer citations, streamed
replies, chat history that survives a refresh, cost controls, model failover,
deployment.

Next: per-user accounts replacing the shared passcode.

### Streaming

Answers stream word by word as newline-delimited JSON (`{"t":"delta"}` lines,
then one `{"t":"done"}` carrying the role, model and sources). Retry and
failover all happen before the first byte: Google returns a status code before
any text, so a busy or exhausted model is swapped out while the reply is still
an ordinary JSON response.

Measured honestly: on a short answer the first words arrived at 7.9s and the
last at 8.1s. Nearly all of the wait is document search before generation
starts, so streaming mainly helps longer answers. The loading label says
"checking your course notes" because that is what is happening.

### Known limitations

- Teacher access is one shared passcode, not per-user accounts. Everyone on
  staff uses the same secret and it cannot be revoked individually.
- Sign-in is identity only. It gates the page, not the data, and the session
  lives in the browser, so it proves nothing to the server by design.
- The email option does not verify anything. It exists so the flow can be
  demonstrated without paying for a mail sender.
- Uploads are capped at 4MB by Vercel's request body limit. Large textbooks
  need splitting.
- Local and deployed stores are separate, so a document uploaded in one is not
  visible in the other. Upload through the environment you want it in.
- A store listing has, once, returned the other environment's stores for a
  single request from a fresh connection. It did not reproduce in 24 further
  local calls or 15 production calls, so it is noted rather than engineered
  around. If a published subject ever answers "not uploaded yet", this is why.
