import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";

export function verifyDatabase(client: DatabaseSync) {
  if (
    client.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
    client.prepare("PRAGMA foreign_key_check").get()
  ) {
    throw new Error("SQLite integrity or foreign key check failed");
  }
}

export function backupDatabase(client: DatabaseSync, path: string, reason: string) {
  const folder = join(dirname(path), "backups");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const target = join(
    folder,
    `${basename(path)}-${reason}-${Date.now()}-${crypto.randomUUID()}.sqlite`,
  );
  const temp = target + ".tmp";
  try {
    client.prepare("VACUUM INTO ?").run(temp);
    using copy = new DatabaseSync(temp, { readOnly: true });
    verifyDatabase(copy);
    renameSync(temp, target);
    return target;
  } finally {
    rmSync(temp, { force: true });
  }
}

export function connect(path: string) {
  const client = new DatabaseSync(path, { timeout: 5000, enableForeignKeyConstraints: true });
  try {
    if (client.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode !== "wal")
      throw new Error("SQLite WAL unavailable");
    client.exec("PRAGMA synchronous=FULL");
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

// A separate SQLite file provides a crash-released process lock without holding
// a transaction on the board. A second server must not serve stale live streams.
export function openDatabase(path: string, allowCreate = false, migrationsFolder = "drizzle") {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(path + ".lock");
  let client: DatabaseSync | undefined;
  try {
    lock.exec("BEGIN EXCLUSIVE");
    const existing = existsSync(path) && statSync(path).size > 0;
    if (!existing && !allowCreate)
      throw new Error("Missing board database. Check the volume or restore a backup.");
    client = connect(path);
    const config = { migrationsFolder };
    const files = readMigrationFiles(config);
    const applied = existing
      ? client.prepare("SELECT name,hash FROM __drizzle_migrations ORDER BY id").all()
      : [];
    if (
      !files.length ||
      (existing && !applied.length) ||
      applied.some((row, i) => row.name !== files[i]?.name || row.hash !== files[i]?.hash)
    )
      throw new Error("Unrecognized database or divergent migration history");
    const db = drizzle({ client });
    if (applied.length < files.length) {
      if (existing) backupDatabase(client, path, "pre-migration");
      migrate(db, config);
    }
    verifyDatabase(client);
    return {
      db,
      close: () => {
        db.$client.close();
        lock.close();
      },
    };
  } catch (error) {
    client?.close();
    lock.close();
    throw error;
  }
}
