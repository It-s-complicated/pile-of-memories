import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { expect, it, vi } from "vite-plus/test";
import { importDigest, importPostgres } from "./import-postgres";
import { openDatabase } from "../src/lib/server/db/migrate";
import { getBoardSnapshot } from "../src/lib/server/database";
import { claimCapture, publishCapture, saveCapture } from "../src/lib/server/captures";

let board: ReturnType<typeof openDatabase>;
vi.mock("../src/lib/server/db/client", () => ({ getDb: () => board.db }));

// Only a fresh, synthetic local PostgreSQL container. Never read an app URL.
const port = Number(process.env.IMPORT_TEST_PORT);
it.skipIf(!port)(
  "imports both production layouts, receipts, pending Markdown, labels, identities and analytics",
  async ({ onTestFinished }) => {
    const folder = mkdtempSync(join(tmpdir(), "memories-import-"));
    const source = `postgresql://postgres:fixture@127.0.0.1:${port}/memories_import_test`;
    const pg = new Client({ connectionString: source });
    await pg.connect();
    onTestFinished(async () => {
      await pg.end();
      rmSync(folder, { recursive: true });
    });
    expect(
      (await pg.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows,
    ).toEqual([]);
    const migrations = readdirSync("migrations")
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const file of migrations.slice(0, 8))
      await pg.query(readFileSync(join("migrations", file), "utf8"));
    const id = crypto.randomUUID();
    await pg.query(`
    DELETE FROM memory_labels WHERE name='React';
    INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('owner','Owner','test@example.invalid',true);
    INSERT INTO account (id,"accountId","providerId","userId","accessToken","updatedAt")
      VALUES ('account','subject','pocket-id','owner','encrypted-token',now());
    INSERT INTO session (id,"expiresAt",token,"updatedAt","userId") VALUES ('session',now(),'secret',now(),'owner');
    INSERT INTO verification (id,identifier,value,"expiresAt") VALUES ('v','test','challenge',now());
    INSERT INTO cards (id,title,kind,body,x,y,archived,tags,topics,created_at)
      VALUES ('${id}','Archived','note',E'    text  \\r\\n',-1.25,10,true,ARRAY['Project'],ARRAY['Vue','AI'],'2024-01-02T03:04:05.678Z');
    INSERT INTO analytics_ai_exploration_runs(id,session_id,operation,status,provider,model,selected_card_count,question_character_count)
      VALUES ('${id}','${id}','related','started','test','test',1,0);
    INSERT INTO analytics_ai_exploration_events(id,session_id,event,run_id,card_id)
      VALUES ('${id}','${id}','idea_saved','${id}','${id}');
    INSERT INTO analytics_ai_enrichment_attempts (id,status,provider,model,prompt_version,input_character_count,existing_tag_count,
      generated_tag_fingerprints,exploration_run_id,provider_cost,latency_ms,completed_at)
      VALUES ('${id}','succeeded','test','test','v1',10,0,ARRAY['fingerprint'],'${id}',0.125,120,now());
    INSERT INTO analytics_ai_enrichment_reviews (id,attempt_id,card_id,result_source,title_exact_match,final_tag_count)
      VALUES ('${id}','${id}','${id}','ai',true,1);
  `);
    const first = join(folder, "first.sqlite");
    await expect(importPostgres(source, "0009", first)).rejects.toThrow("version");
    expect(existsSync(first)).toBe(false);
    await importPostgres(source, "0008", first);
    await expect(importPostgres(source, "0008", first)).rejects.toThrow("exists");
    board = openDatabase(first);
    try {
      const snapshot = await getBoardSnapshot();
      expect(snapshot.pendingMemories).toEqual([]);
      expect(snapshot.memories).toMatchObject([
        {
          id,
          archived: true,
          kind: "note",
          body: "    text  \r\n",
          position: { x: -1.25, y: 10 },
          tags: ["Project"],
          topics: ["Vue", "AI"],
          createdAt: "2024-01-02T03:04:05.678Z",
        },
      ]);
      expect(snapshot.vocabulary.some((l) => l.name === "React")).toBe(false);
      const db = board.db.$client;
      const verified = join(folder, "verified.sqlite");
      const expected = { digest: importDigest(db), approvedSubject: "subject" };
      await expect(
        importPostgres(source, "0008", verified, { ...expected, approvedSubject: "different" }),
      ).rejects.toThrow("mismatch");
      expect(existsSync(verified)).toBe(false);
      await importPostgres(source, "0008", verified, expected);
      expect(existsSync(verified)).toBe(true);
      await pg.query("UPDATE cards SET x=123 WHERE id=$1", [id]);
      const stale = join(folder, "stale.sqlite");
      await expect(importPostgres(source, "0008", stale, expected)).rejects.toThrow("mismatch");
      expect(existsSync(stale)).toBe(false);
      expect(
        db.prepare("SELECT * FROM account JOIN user ON account.userId=user.id").get(),
      ).toMatchObject({
        accountId: "subject",
        userId: "owner",
        emailVerified: 1,
        accessToken: "encrypted-token",
      });
      expect(db.prepare("SELECT id FROM session UNION SELECT id FROM verification").all()).toEqual(
        [],
      );
      expect(db.prepare("SELECT * FROM analytics_ai_enrichment_latency").get()).toMatchObject({
        p95_latency_ms: 120,
      });
      expect(db.prepare("SELECT * FROM analytics_ai_enrichment_acceptance").get()).toMatchObject({
        exact_title_acceptance: 1,
      });
      expect(db.prepare("SELECT * FROM analytics_ai_exploration_funnel").get()).toMatchObject({
        ideas_saved: 1,
      });
    } finally {
      board.close();
    }

    await pg.query(readFileSync(join("migrations", migrations[8]), "utf8"));
    const pending = {
      id: crypto.randomUUID(),
      body: "    👋  \r\n\tmore  ",
      title: "Test",
      sourceIds: [id],
    };
    const position = { x: 4, y: 3 };
    const deleted = crypto.randomUUID();
    await pg.query(
      `INSERT INTO memory_captures(id,fingerprint,pending,attempts,next_attempt_at)
    VALUES ($1,sha256(convert_to($2,'UTF8')),$3,2,now()-interval '10 minutes'),
    ($4,NULL,NULL,1,NULL), ($5,sha256(convert_to($6,'UTF8')),NULL,1,NULL)`,
      [
        pending.id,
        JSON.stringify(pending),
        { ...pending, position },
        deleted,
        id,
        JSON.stringify({ id, body: "Before edits" }),
      ],
    );
    const next = join(folder, "next.sqlite");
    await expect(importPostgres(source, "0008", next)).rejects.toThrow("version");
    await importPostgres(source, "0009", next);
    board = openDatabase(next);
    try {
      expect(await saveCapture({ ...pending, position })).toBe("saved");
      expect(await saveCapture({ id, body: "Before edits", position })).toBe("saved");
      expect(await saveCapture({ id: deleted, body: "Deleted", position })).toBe("unavailable");
      const lease = (await claimCapture())!;
      expect(lease.attempts).toBe(3);
      expect(await publishCapture(lease)).toBe(true);
      expect(await publishCapture(lease)).toBe(false);
      expect((await getBoardSnapshot()).memories[1]).toMatchObject({
        body: pending.body,
        title: "Test",
        position,
      });
    } finally {
      board.close();
    }
    await pg.query(
      "INSERT INTO memory_labels (name,kind) VALUES ('École','tag'),('École','topic')",
    );
    const invalid = join(folder, "rejected.sqlite");
    await expect(importPostgres(source, "0009", invalid)).rejects.toThrow();
    expect(existsSync(invalid)).toBe(false);
  },
);
