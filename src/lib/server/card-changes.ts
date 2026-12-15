import { DATABASE_LISTEN_CONNECTION_STRING } from "$app/env/private";
import { Client, type Notification } from "pg";
import { databaseSslConfig } from "./database-options.js";

const CARD_CHANGE_CHANNEL = "cards_changed";

export async function* streamCardSnapshots<T>(
  readSnapshot: () => Promise<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  const client = new Client({
    connectionString: DATABASE_LISTEN_CONNECTION_STRING,
    ssl: databaseSslConfig,
  });
  let changed = Promise.withResolvers<void>();
  let connectionError: Error | null = null;
  let connected = false;
  let listening = false;
  let closing = false;

  const notify = () => changed.resolve();
  const onNotification = (message: Notification) => {
    if (message.channel === CARD_CHANGE_CHANNEL) notify();
  };
  const onError = (error: Error) => {
    if (!closing && !signal.aborted) {
      connectionError ??= error;
      notify();
    }
  };
  const onEnd = () => {
    if (!closing && !signal.aborted) {
      connectionError ??= new Error("PostgreSQL listener connection closed");
      notify();
    }
  };

  client.on("notification", onNotification);
  client.on("error", onError);
  client.on("end", onEnd);
  signal.addEventListener("abort", notify);

  try {
    if (signal.aborted) return;
    yield await readSnapshot();
    if (signal.aborted) return;

    await client.connect();
    connected = true;
    if (signal.aborted) return;

    await client.query(`LISTEN ${CARD_CHANGE_CHANNEL}`);
    listening = true;

    if (signal.aborted) return;
    if (connectionError) throw connectionError;
    // Reconcile changes made between the first read and subscribing.
    yield await readSnapshot();

    while (!signal.aborted) {
      if (connectionError) throw connectionError;
      await changed.promise;
      changed = Promise.withResolvers<void>();
      if (signal.aborted) break;
      if (connectionError) throw connectionError;
      yield await readSnapshot();
    }
  } finally {
    closing = true;
    signal.removeEventListener("abort", notify);
    client.off("notification", onNotification);
    client.off("error", onError);
    client.off("end", onEnd);
    if (listening && !connectionError) {
      await client.query(`UNLISTEN ${CARD_CHANGE_CHANNEL}`).catch(() => {});
    }
    if (connected) {
      await client.end().catch(() => {});
    }
  }
}
