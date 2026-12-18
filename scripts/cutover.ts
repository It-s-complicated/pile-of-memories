import { importPostgres } from "./import-postgres.ts";

// Run only in Docker's explicit cutover target, with the old app stopped.
// Never create a blank board or start a worker as a side effect of migration.
const env = process.env;
const match = /^(0008|0009):([a-f0-9]{64})$/.exec(env.CUTOVER_SNAPSHOT ?? "");
const version = match?.[1];
if (
  (version !== "0008" && version !== "0009") ||
  !match ||
  env.DATABASE_PREVIEW !== "false" ||
  env.DATABASE_PATH !== "/data/memories.sqlite" ||
  !env.DATABASE_CONNECTION_STRING ||
  !env.APPROVED_OIDC_SUB
)
  throw new Error("Missing or unsafe cutover configuration");

try {
  const counts = await importPostgres(env.DATABASE_CONNECTION_STRING, version, env.DATABASE_PATH, {
    digest: match[2],
    approvedSubject: env.APPROVED_OIDC_SUB,
  });
  console.log("SQLite cutover verified and installed", JSON.stringify(counts));
} catch {
  // Do not leak driver errors containing production data or credentials.
  console.error("SQLite cutover failed. Check source, digest, owner and fresh destination.");
  process.exitCode = 1;
}
