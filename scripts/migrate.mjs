// Apply db/*.sql in filename order.
//
//   node scripts/migrate.mjs                 uses DATABASE_URL from .env
//   node scripts/migrate.mjs --url <url>     one-off, e.g. a preview branch
//
// Every file is written to be re-runnable (create table if not exists), and
// applied ones are recorded, so running this twice is a no-op rather than an
// error. There is no down migration: this database holds chat history, and a
// scripted rollback that drops it is a louder footgun than a manual one.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { readDotEnv } from "./dotenv.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
Object.assign(process.env, readDotEnv(path.join(ROOT, ".env")));

const args = process.argv.slice(2);
const i = args.indexOf("--url");
// Prefer the unpooled connection for DDL. Neon's DATABASE_URL points at
// PgBouncer in transaction mode, where a multi-statement migration can be split
// across connections; the unpooled host is a direct Postgres connection, which
// is what a migration wants. Vercel's Neon integration sets both.
const url = i === -1
  ? (process.env.DATABASE_URL_UNPOOLED || process.env.POSTGRES_URL_NON_POOLING || process.env.DATABASE_URL)
  : args[i + 1];
if (!url) {
  console.error("No database. Set DATABASE_URL in .env, or pass --url <connection string>.");
  console.error("Prefer the unpooled/direct connection string for migrations.");
  console.error("On Vercel: Storage > Create Database > Neon, which sets DATABASE_URL for you.");
  process.exit(1);
}

const dir = path.join(ROOT, "db");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const client = new pg.Client({ connectionString: url });
await client.connect();

await client.query(`create table if not exists schema_migrations (
  filename   text primary key,
  applied_at timestamptz not null default now()
)`);
const { rows } = await client.query("select filename from schema_migrations");
const done = new Set(rows.map((r) => r.filename));

let applied = 0;
for (const file of files) {
  if (done.has(file)) {
    console.log(`  skip   ${file}`);
    continue;
  }
  // One transaction per file, so a half-applied migration is not a state.
  await client.query("begin");
  try {
    await client.query(readFileSync(path.join(dir, file), "utf8"));
    await client.query("insert into schema_migrations (filename) values ($1)", [file]);
    await client.query("commit");
    console.log(`  applied ${file}`);
    applied += 1;
  } catch (err) {
    await client.query("rollback");
    console.error(`  FAILED  ${file}: ${err.message}`);
    await client.end();
    process.exit(1);
  }
}

const { rows: tables } = await client.query(
  `select table_name from information_schema.tables where table_schema = 'public' order by table_name`
);
await client.end();
console.log(`${applied} applied, ${files.length - applied} already there. Tables: ${tables.map((t) => t.table_name).join(", ")}`);
