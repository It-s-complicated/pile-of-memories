import { mkdtempSync, readdirSync, rmSync, mkdirSync, writeFileSync, cpSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { backupDatabase, openDatabase } from "./db/migrate";

it("restores committed WAL data without uncommitted changes from a running board", ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "memories-test-"));
  const path = join(folder, "board.sqlite");
  const board = openDatabase(path, true);
  onTestFinished(() => {
    board.close();
    rmSync(folder, { recursive: true });
  });
  board.db.$client.exec(
    "DELETE FROM memory_labels WHERE name='Vue'; BEGIN; DELETE FROM memory_labels WHERE name='CSS'",
  );
  using reader = new DatabaseSync(path, { readOnly: true });
  const copy = backupDatabase(reader, path, "scheduled");
  board.db.$client.exec("ROLLBACK");
  const restored = openDatabase(copy);
  try {
    expect(
      restored.db.$client
        .prepare("SELECT name FROM memory_labels WHERE name IN ('Vue','CSS')")
        .all(),
    ).toEqual([{ name: "CSS" }]);
  } finally {
    restored.close();
  }
});

it("refuses a missing production board, excludes overlapping servers and backs up only before upgrades", ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "memories-test-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const path = join(folder, "board.sqlite");
  expect(() => openDatabase(path)).toThrow("Missing board");
  const board = openDatabase(path, true);
  board.db.$client.exec("DELETE FROM memory_labels WHERE name='Vue'");
  expect(() => openDatabase(path)).toThrow();
  board.close();
  openDatabase(path).close();
  expect(readdirSync(folder)).not.toContain("backups");
  const migrations = join(folder, "drizzle");
  cpSync("drizzle", migrations, { recursive: true });
  const future = join(migrations, "20990101000000_next");
  mkdirSync(future);
  writeFileSync(join(future, "migration.sql"), "DELETE FROM memory_labels;");
  const upgraded = openDatabase(path, false, migrations);
  expect(upgraded.db.$client.prepare("SELECT name FROM memory_labels").get()).toBeUndefined();
  upgraded.close();
  expect(() => openDatabase(path)).toThrow("divergent");
  const backups = join(folder, "backups");
  expect(readdirSync(backups)).toHaveLength(1);
  using restored = new DatabaseSync(join(backups, readdirSync(backups)[0]));
  expect(restored.prepare("SELECT name FROM memory_labels WHERE name='Vue'").get()).toBeUndefined();
  expect(restored.prepare("SELECT name FROM memory_labels WHERE name='CSS'").get()).toBeDefined();
});
