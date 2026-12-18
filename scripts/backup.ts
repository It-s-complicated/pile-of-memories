import { DatabaseSync } from "node:sqlite";
import { backupDatabase } from "../src/lib/server/db/migrate.ts";

const path = process.env.DATABASE_PATH;
if (!path) throw new Error("Set DATABASE_PATH");
using source = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
console.log(backupDatabase(source, path, "scheduled"));
