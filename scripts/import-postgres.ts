import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Client, type QueryResult } from "pg";
import * as z from "zod";
import { captureInputSchema, cardInputSchema } from "../src/lib/card.ts";
import { labelDefinitionSchema } from "../src/lib/labels.ts";
import { labelKey } from "../src/lib/server/db/label-key.ts";
import { openDatabase, verifyDatabase } from "../src/lib/server/db/migrate.ts";

// FK order. Never import sessions or in-flight OAuth challenges.
const tables = [
  "user",
  "account",
  "memory_labels",
  "cards",
  "analytics_ai_exploration_runs",
  "analytics_ai_exploration_events",
  "analytics_ai_enrichment_attempts",
  "analytics_ai_enrichment_reviews",
];

async function snapshot(connectionString: string, version: "0008" | "0009") {
  const pg = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  try {
    await pg.connect();
    await pg.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    // Fail rather than silently copy a subset under row-level security.
    await pg.query("SET LOCAL row_security = off");
    const result = await pg.query(
      "SELECT to_regclass('public.memory_captures') IS NOT NULL AS present",
    );
    const present = result.rows[0].present;
    if (present !== (version === "0009")) throw new Error("Source version mismatch");
    const data = new Map<string, QueryResult>();
    for (const name of present ? [...tables, "memory_captures"] : tables) {
      data.set(name, await pg.query(`SELECT * FROM public."${name}"`));
    }
    await pg.query("COMMIT");
    return data;
  } finally {
    await pg.end();
  }
}

function sqliteValue(name: string, column: string, value: unknown): SQLInputValue {
  if (value === null) return null;
  if (value instanceof Date)
    return name === "user" || name === "account" ? value.toISOString() : value.getTime();
  if (Buffer.isBuffer(value)) return value.toString("hex");
  if (typeof value === "boolean") return Number(value);
  if (column === "pending" || column === "generated_tag_fingerprints") return JSON.stringify(value);
  if (column === "provider_cost") return z.coerce.number().nonnegative().parse(value);
  return z.union([z.string(), z.number()]).parse(value);
}

function copySnapshot(db: DatabaseSync, data: Map<string, QueryResult>) {
  const counts: Record<string, number> = { card_labels: 0 };
  const labels = new Map<string, z.infer<typeof labelDefinitionSchema>>();
  const assign = db.prepare("INSERT INTO card_labels(card_id,label_id,ordinal) VALUES (?,?,?)");
  // Replace, don't merge: the owner may have deleted every seeded label.
  db.exec("DELETE FROM memory_labels");
  for (const [table, { fields, rows }] of data) {
    // Use destination column names only, never source-controlled SQL.
    const columns = db
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .map((row) => String(row.name));
    const expected = columns.filter((col) => col !== "name_key");
    if (table === "cards") expected.push("tags", "topics");
    if (fields.length !== expected.length || fields.some((f) => !expected.includes(f.name)))
      throw new Error("Unexpected columns");
    const insert =
      db.prepare(`INSERT INTO "${table}" (${columns.map((c) => '"' + c + '"').join(",")})
      VALUES (${columns.map(() => "?").join(",")})`);
    for (const row of rows) {
      if (table === "memory_labels") {
        const label = labelDefinitionSchema.parse(row);
        labels.set(label.name, label);
        row.name_key = labelKey(label.name);
      }
      if (table === "memory_captures" && row.pending !== null) {
        const pending = captureInputSchema.parse(row.pending);
        if (row.id !== pending.id) throw new Error("Capture ID mismatch");
      }
      insert.run(...columns.map((col) => sqliteValue(table, col, row[col])));
      if (table === "cards") {
        const { id, kind, title, body, x, y, tags, topics, archived } = row;
        cardInputSchema.parse({
          id,
          kind,
          title,
          body,
          position: { x, y },
          tags,
          topics,
          archived,
        });
        for (const [ordinal, name] of [...tags, ...topics].entries()) {
          const label = labels.get(name);
          if (!label || label.kind !== (ordinal < tags.length ? "tag" : "topic"))
            throw new Error("Unresolved assignment");
          assign.run(id, label.id, ordinal);
          counts.card_labels++;
        }
      }
    }
    counts[table] = rows.length;
  }
  for (const [table, expected] of Object.entries(counts)) {
    if (db.prepare(`SELECT count(*) AS n FROM "${table}"`).get()?.n !== expected)
      throw new Error("Row count mismatch");
  }
  return counts;
}

// Compare the actual imported rows, not SQLite file bytes (page layout and
// migration ledger timestamps can differ between a rehearsal and cutover).
export function importDigest(db: DatabaseSync) {
  const hash = createHash("sha256");
  for (const table of [...tables, "memory_captures", "card_labels"]) {
    const order = table === "card_labels" ? "card_id,ordinal" : "id";
    hash.update(table);
    for (const row of db.prepare(`SELECT * FROM "${table}" ORDER BY ${order}`).iterate())
      hash.update(JSON.stringify(row));
  }
  return hash.digest("hex");
}

export async function importPostgres(
  source: string,
  version: "0008" | "0009",
  target: string,
  expected?: { digest: string; approvedSubject: string },
) {
  if (["", "-wal", "-shm", "-journal", ".lock"].some((suffix) => existsSync(target + suffix)))
    throw new Error("Destination already exists");
  const data = await snapshot(source, version);
  // Build privately on the destination filesystem. No network calls inside
  // SQLite transactions, and a crash can never expose a partial board.
  const folder = mkdtempSync(join(dirname(target), ".import-"));
  const path = join(folder, "board.sqlite");
  try {
    const { db, close } = openDatabase(path, true);
    let counts;
    try {
      counts = db.transaction(() => copySnapshot(db.$client, data));
      verifyDatabase(db.$client);
      if (expected) {
        const owner = db.$client
          .prepare("SELECT 1 FROM account WHERE providerId = 'pocket-id' AND accountId = ?")
          .get(expected.approvedSubject);
        if (!owner || importDigest(db.$client) !== expected.digest)
          throw new Error("Identity or snapshot mismatch");
      }
      const checkpoint = db.$client.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      if (checkpoint?.busy !== 0) throw new Error("Could not checkpoint import");
    } finally {
      close();
    }
    // A hard link is atomic and unlike rename never overwrites an existing file.
    chmodSync(path, 0o600);
    linkSync(path, target);
    return counts;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const source = process.env.IMPORT_POSTGRES_URL;
  const [version, target] = process.argv.slice(2);
  if (
    !source ||
    !/^postgres(ql)?:\/\//.test(source) ||
    !target ||
    !["0008", "0009"].includes(version)
  )
    throw new Error("Set IMPORT_POSTGRES_URL and pass 0008 or 0009 and a fresh destination path");
  try {
    console.log(
      "Verified rows:",
      await importPostgres(source, z.enum(["0008", "0009"]).parse(version), resolve(target)),
    );
  } catch {
    // Driver errors and validation issues can contain secrets or private text.
    console.error(
      "Import failed. Check source version, schema, privileges, labels, pending data and fresh output path.",
    );
    process.exitCode = 1;
  }
}
