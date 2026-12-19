#!/usr/bin/env bash
# Manual, noncommercial release check. Only provisioning needs network access.
set -euo pipefail
image=${1:?Pass the locally built embeddings image}
volume=$(docker volume create)
app=
cleanup() {
  if [[ -n $app ]]; then docker rm -f "$app" >/dev/null; fi
  docker volume rm "$volume" >/dev/null
}
trap cleanup EXIT
board=(-v "$volume:/data" -e DATABASE_PATH=/data/memories.sqlite -e DATABASE_PREVIEW=false
  -e COOLIFY_BRANCH=main -e COOLIFY_CONTAINER_NAME=smoke)
model=/data/jina-v5-nano-matching-a75863a1

docker run --rm --network none "${board[@]}" "$image" node --input-type=module -e '
  import {openDatabase} from "./src/lib/server/db/migrate.ts";
  const board = openDatabase(process.env.DATABASE_PATH, true);
  const insert = board.db.$client.prepare("INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at) VALUES (?,?,?,?,0,0,0,1,1)");
  const prefix = " apple".repeat(2050);
  insert.run("a", "note", "Orchard", prefix + " pie".repeat(6200));
  insert.run("b", "note", "Orchard", prefix + " garden");
  board.close();'

docker run --rm "${board[@]}" "$image" node scripts/provision-embeddings.ts
docker run --rm --network none "${board[@]}" "$image" node scripts/provision-embeddings.ts
ready() {
  local health
  health=$(docker inspect --format '{{index .Config.Healthcheck.Test 1}}' "$app")
  for _ in {1..20}; do
    if docker exec "$app" sh -c "$health"; then return; fi
    sleep 1
  done
  return 1
}
start() {
  app=$(docker run -d --network none --memory 3g --env-file .env.mock "${board[@]}" \
    -e LOCAL_EMBEDDINGS=true -e LOCAL_EMBEDDING_MODEL="$model" "$image")
  ready
  docker exec "$app" node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  import { setTimeout } from "node:timers/promises";
  using db = new DatabaseSync(process.env.DATABASE_PATH, {readOnly: true});
  for (let i=0; i<90; i++) {
    if (db.prepare("SELECT count(*) n FROM relationship_discoveries WHERE score > 0.99999").get().n === 2) process.exit(0);
    await setTimeout(1000);
  }
  process.exit(1);'
}
start
cache_time() { docker exec "$app" stat -c %y /data/memories.sqlite.embeddings.sqlite; }
before=$(cache_time)
# Require new evidence after restart, without rewriting the unchanged vector cache.
docker rm -f "$app" >/dev/null
app=
docker run --rm --network none "${board[@]}" "$image" node -e '
  new (require("node:sqlite").DatabaseSync)(process.env.DATABASE_PATH).exec("DELETE FROM relationship_discoveries")'
start
test "$before" = "$(cache_time)"
