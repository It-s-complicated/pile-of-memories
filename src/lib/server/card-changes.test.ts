import { expect, it } from "vite-plus/test";
import { boardChanged, streamCardSnapshots } from "./card-changes";

it("subscribes before reads, coalesces bursts, and reconciles on reconnect", async () => {
  let value = 0;
  const controller = new AbortController();
  const stream = streamCardSnapshots(async () => value, controller.signal);
  const first = stream.next();
  value++;
  boardChanged();
  value++;
  boardChanged();
  expect((await first).value).toBe(0);
  expect((await stream.next()).value).toBe(2);
  const waiting = stream.next();
  controller.abort();
  expect((await waiting).done).toBe(true);
  value++;
  boardChanged();
  const reconnected = streamCardSnapshots(async () => value, new AbortController().signal);
  expect((await reconnected.next()).value).toBe(3);
  await reconnected.return(undefined);
});
