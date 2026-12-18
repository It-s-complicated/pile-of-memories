// Share subscriptions across dev module reloads. A process lock keeps all
// writers and readers of a board in this one runtime.
const runtime = globalThis as { boardListeners?: Set<() => void> };
const listeners = (runtime.boardListeners ??= new Set<() => void>());

export function boardChanged() {
  for (const notify of listeners) notify();
}

export async function* streamCardSnapshots<T>(
  readSnapshot: () => Promise<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  let changed = Promise.withResolvers<void>();
  const notify = () => changed.resolve();
  listeners.add(notify);
  signal.addEventListener("abort", notify);
  try {
    while (!signal.aborted) {
      // Subscribe before reading, including on reconnect. Changes while
      // reading or yielding coalesce into one more authoritative snapshot.
      yield await readSnapshot();
      await changed.promise;
      changed = Promise.withResolvers<void>();
    }
  } finally {
    listeners.delete(notify);
    signal.removeEventListener("abort", notify);
  }
}
