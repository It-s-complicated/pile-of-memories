import { EventEmitter } from "node:events";
import { expect, it, vi } from "vite-plus/test";

const { connect, query, end, emitters } = vi.hoisted(() => ({
  connect: vi.fn(async () => {}),
  query: vi.fn(async () => ({ rows: [] })),
  end: vi.fn(async () => {}),
  emitters: [] as EventEmitter[],
}));
vi.mock("pg", () => ({
  Client: class extends EventEmitter {
    constructor() {
      super();
      emitters.push(this);
    }
    connect = connect;
    query = query;
    end = end;
  },
}));
vi.mock("$app/env/private", () => ({
  DATABASE_LISTEN_CONNECTION_STRING: "test",
  DATABASE_SSL: "true",
}));

import { streamCardSnapshots } from "./card-changes";

it("reads before LISTEN, reconciles the subscription gap and closes on abort", async () => {
  connect.mockClear();
  query.mockClear();
  end.mockClear();
  emitters.length = 0;

  let cards = ["first"];
  const controller = new AbortController();
  const stream = streamCardSnapshots(async () => cards, controller.signal);
  expect((await stream.next()).value).toEqual(["first"]);
  expect(connect).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();

  cards = ["changed before subscribing"];
  expect((await stream.next()).value).toEqual(cards);
  expect(connect).toHaveBeenCalledOnce();
  expect(query).toHaveBeenCalledWith("LISTEN cards_changed");

  const client = emitters[0];
  for (const title of ["first notification", "second notification"]) {
    const changed = stream.next();
    cards = [title];
    client.emit("notification", { channel: "cards_changed", processId: 1 });
    expect((await changed).value).toEqual(cards);
  }

  const waiting = stream.next();
  controller.abort();
  expect((await waiting).done).toBe(true);
  expect(query).toHaveBeenCalledWith("UNLISTEN cards_changed");
  expect(end).toHaveBeenCalledOnce();
});

it("propagates listener connection errors cleanly and ends the client", async () => {
  connect.mockClear();
  query.mockClear();
  end.mockClear();
  emitters.length = 0;

  const controller = new AbortController();
  const stream = streamCardSnapshots(async () => ["snapshot"], controller.signal);
  expect((await stream.next()).value).toEqual(["snapshot"]);
  expect((await stream.next()).value).toEqual(["snapshot"]);

  const waiting = stream.next();
  const failure = new Error("connection terminated unexpectedly");
  emitters[0].emit("error", failure);
  await expect(waiting).rejects.toThrow(failure);
  expect(end).toHaveBeenCalledOnce();
});
