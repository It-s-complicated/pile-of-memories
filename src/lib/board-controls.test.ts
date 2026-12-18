import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Card, CaptureInput } from "./card";
import { cardToMemoryNode } from "./scene";

const { cards, labels, local, capture, move } = vi.hoisted(() => {
  const query = () => ({
    current: [] as unknown[],
    ready: true,
    done: false,
    error: undefined as { message: string } | undefined,
    reconnect: vi.fn<() => Promise<void>>(),
  });
  return {
    cards: query(),
    labels: query(),
    local: { data: [] as Card[], isReady: true },
    capture: vi.fn<(input: CaptureInput) => Promise<{ id: string }>>(),
    move: vi.fn(),
  };
});

vi.mock("./cards.remote", () => ({
  getLiveCards: () => cards,
  updateCard: { pending: 0 },
  deleteCard: { pending: 0 },
  captureMemory: capture,
  updateCardPositions: move,
}));
vi.mock("./labels.remote", () => ({ getLiveLabels: () => labels }));
vi.mock("./capture-navigation", () => ({ openCapture: vi.fn(), closeCapture: vi.fn() }));
vi.mock("./card-collection", () => ({
  openCardCache: async () => ({ close: vi.fn(), replace: vi.fn() }),
}));
vi.mock("$app/state", () => ({ page: { url: new URL("https://memories.example.com") } }));
vi.mock("@tanstack/svelte-db", () => ({
  useLiveQuery: () => local,
}));

import { BoardState } from "./board-controls.svelte";

it("keeps the exploration session and forwards idea context with capture", async () => {
  const board = new BoardState("owner");
  board.explorationSeedId = "source-card";
  const draft = {
    title: "New possibility",
    body: "An idea inspired by the cards.",
    kind: "idea" as const,
    sourceIds: ["source-card"],
    exploration: { sessionId: "session", runId: "run", ideaIndex: 1, sourceCardCount: 1 },
  };
  board.captureIdea(draft);
  expect(board.explorationSeedId).toBe("source-card");
  expect(board.captureDraft).toEqual(draft);
  await board.addMemory({ id: "idea", ...draft });
  expect(capture).toHaveBeenCalledWith(expect.objectContaining({ ...draft, id: "idea" }));
  board.openCapture();
  expect(board.captureDraft).toBeUndefined();
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("localStorage", { setItem: vi.fn() });
  local.data = [];
  capture.mockReset().mockImplementation(async ({ id }) => ({ id }));
  move.mockReset().mockResolvedValue([]);
  labels.ready = true;
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
  for (const query of [cards, labels]) {
    query.current = [];
    query.done = false;
    query.error = undefined;
    query.reconnect.mockReset().mockImplementation(async () => {
      query.done = false;
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function memory(id: string, x = 1200): Card {
  return {
    id,
    title: "Test",
    body: "Memory",
    kind: "note",
    tags: [],
    topics: [],
    links: [],
    archived: false,
    createdAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    position: { x, y: 800 },
  };
}

function withViewport() {
  const board = new BoardState("owner");
  const controller = { center: vi.fn(), fit: vi.fn(), restore: vi.fn() };
  board.viewportController = controller;
  board.canvasWidth = 1000;
  board.canvasHeight = 600;
  board.viewport = { x: 100, y: 50, zoom: 0.5 };
  return { board, ...controller };
}

it("saves raw Markdown and a viewport fallback, without labels, local placement or preview", async () => {
  labels.ready = false;
  const { board, fit, center } = withViewport();
  const draft = { id: "capture", body: "    code  \n" };
  capture.mockRejectedValueOnce(new Error("Database unavailable"));
  await expect(board.addMemory(draft)).rejects.toThrow("Database unavailable");
  expect(board.memorySaved).toBe(false);
  await board.addMemory(draft);
  expect(capture.mock.calls).toEqual(Array(2).fill([{ ...draft, position: { x: 640, y: 390 } }]));
  expect(board.nodes).toEqual([]);
  expect(fit).not.toHaveBeenCalled();
  expect(center).not.toHaveBeenCalled();
  expect(board.memorySaved).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(board.memorySaved).toBe(false);
});

it("reveals only the originating tab's published and measured node, once", async () => {
  const { board, center } = withViewport();
  const other = withViewport();
  await board.addMemory({ id: "saved", body: "Memory" });
  const node = cardToMemoryNode(memory("saved"));
  board.nodes = [node];
  board.revealCapture();
  expect(center).not.toHaveBeenCalled();
  board.nodes = other.board.nodes = [{ ...node, measured: { width: 320, height: 360 } }];
  other.board.revealCapture();
  expect(other.center).not.toHaveBeenCalled();
  const close = board.showCardDialog({
    showModal: vi.fn(),
    close: vi.fn(),
  } as unknown as HTMLDialogElement);
  board.revealCapture();
  expect(center).not.toHaveBeenCalled();
  close();
  board.dragging = true;
  board.revealCapture();
  board.dragging = false;
  board.moving = true;
  board.revealCapture();
  board.moving = false;
  expect(center).not.toHaveBeenCalled();
  board.revealCapture();
  board.revealCapture();
  expect(center).toHaveBeenCalledExactlyOnceWith(1360, 980, true);
  expect(board.viewport.zoom).toBe(0.5);
});

it("handles an early publication and ignores late responses to older captures", async () => {
  const { board, center } = withViewport();
  const earlier = Promise.withResolvers<{ id: string }>();
  capture.mockReturnValueOnce(earlier.promise);
  const saving = board.addMemory({ id: "older", body: "First" });
  board.nodes = [memory("older", 200), memory("newer")].map((card) => ({
    ...cardToMemoryNode(card),
    measured: { width: 320, height: 360 },
  }));
  board.revealCapture();
  expect(center).not.toHaveBeenCalled();
  board.openList();
  await board.addMemory({ id: "newer", body: "Next" });
  earlier.resolve({ id: "older" });
  await saving;
  board.revealCapture();
  expect(center).not.toHaveBeenCalled();
  board.closeList();
  board.revealCapture();
  expect(center).toHaveBeenCalledExactlyOnceWith(1360, 980, true);
});

it("invalidates overlapping previews and reveals the newly published card only after Cancel", async () => {
  const kept = memory("kept");
  local.data = [kept, memory("moved", 1600)];
  const { board, center, restore } = withViewport();
  await board.addMemory({ id: "incoming", body: "Memory" });
  await board.previewLayout();
  const proposed = board.nodes[0].position;
  const incoming = { ...memory("incoming"), position: proposed };
  local.data = [kept, incoming];
  expect(board.layoutStale).toBe(true);
  expect(board.nodes.map(({ position }) => position)).toEqual([kept.position, proposed]);
  await board.applyLayout();
  expect(move).not.toHaveBeenCalled();
  expect(board.previewingLayout).toBe(true);
  board.nodes = board.nodes.map((node) => ({ ...node, measured: { width: 320, height: 360 } }));
  board.revealCapture();
  expect(center).not.toHaveBeenCalled();
  await board.cancelLayout();
  expect(restore).toHaveBeenCalledExactlyOnceWith({ x: 100, y: 50, zoom: 0.5 });
  expect(board.nodes.map(({ id }) => id)).toEqual(["kept", "incoming"]);
  board.nodes = board.nodes.map((node) => ({ ...node, measured: { width: 320, height: 360 } }));
  board.revealCapture();
  expect(center).toHaveBeenCalledExactlyOnceWith(proposed.x + 160, proposed.y + 180, true);
});

it.each(["apply", "failure"])("guards manual layout %s with the reviewed board", async (action) => {
  const kept = memory("kept");
  local.data = [kept];
  const { board, restore } = withViewport();
  await board.previewLayout();
  const position = board.nodes[0].position;
  if (action === "failure") move.mockRejectedValueOnce(new Error("Layout save failed"));
  else
    move.mockImplementationOnce(async () => {
      local.data = [{ ...kept, position }];
      return local.data;
    });
  await board.applyLayout();
  expect(move).toHaveBeenCalledExactlyOnceWith({
    positions: [{ id: kept.id, position }],
    expectedBoard: [{ id: kept.id, position: kept.position }],
  });
  expect(board.previewingLayout).toBe(false);
  if (action === "apply") expect(board.nodes[0].position).toEqual(position);
  else {
    expect(board.nodes[0].position).toEqual(kept.position);
    expect(restore).toHaveBeenCalledOnce();
  }
});

it("backs off after stream handshakes followed by database errors, even with stale ready data", async () => {
  const board = new BoardState("owner");
  cards.done = true;
  board.keepLiveUpdatesFlowing();

  for (const [attempt, delay] of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000].entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(cards.reconnect).toHaveBeenCalledTimes(attempt);
    await vi.advanceTimersByTimeAsync(1);
    expect(cards.reconnect).toHaveBeenCalledTimes(attempt + 1);
    expect(labels.reconnect).toHaveBeenCalledTimes(attempt + 1);
    // The HTTP handshake succeeded, but no new query result arrived.
    board.keepLiveUpdatesFlowing();
    cards.error = { message: "Database unavailable" };
    cards.done = true;
    board.keepLiveUpdatesFlowing();
  }
});

it("resets backoff only after both streams yield fresh snapshots", async () => {
  const board = new BoardState("owner");
  cards.done = true;
  board.keepLiveUpdatesFlowing();
  await vi.advanceTimersByTimeAsync(5_000);
  cards.current = [];
  board.keepLiveUpdatesFlowing();
  cards.done = true;
  board.keepLiveUpdatesFlowing();
  await vi.advanceTimersByTimeAsync(10_000);
  cards.current = [];
  labels.current = [];
  board.keepLiveUpdatesFlowing();

  cards.done = true;
  board.keepLiveUpdatesFlowing();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(cards.reconnect).toHaveBeenCalledTimes(3);
});

it.each(["cards", "labels"] as const)(
  "keeps retry deadlines while the other stream updates and %s has ended",
  async (endedStream) => {
    const board = new BoardState("owner");
    const ended = endedStream === "cards" ? cards : labels;
    const live = endedStream === "cards" ? labels : cards;
    let cleanup: (() => void) | void;
    const rerunEffect = () => {
      cleanup?.();
      cleanup = board.keepLiveUpdatesFlowing();
    };

    for (const [attempt, delay] of [5_000, 10_000].entries()) {
      ended.done = true;
      rerunEffect();
      for (let elapsed = 1_000; elapsed < delay; elapsed += 1_000) {
        await vi.advanceTimersByTimeAsync(1_000);
        live.current = [];
        rerunEffect();
        expect(ended.reconnect).toHaveBeenCalledTimes(attempt);
      }
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ended.reconnect).toHaveBeenCalledTimes(attempt + 1);
      expect(live.reconnect).toHaveBeenCalledTimes(attempt + 1);
    }
  },
);

it("cancels a pending retry when both streams recover", async () => {
  const board = new BoardState("owner");
  cards.done = true;
  board.keepLiveUpdatesFlowing();
  await vi.advanceTimersByTimeAsync(5_000);
  cards.done = true;
  board.keepLiveUpdatesFlowing();
  expect(vi.getTimerCount()).toBe(1);

  cards.done = false;
  cards.current = [];
  labels.current = [];
  board.keepLiveUpdatesFlowing();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(cards.reconnect).toHaveBeenCalledTimes(1);
});

it.each(["unmount", "sign out"])(
  "retries rejected handshakes and cancels scheduled work on %s",
  async (action) => {
    const board = new BoardState("owner");
    const unmount = board.mount();
    cards.reconnect.mockRejectedValue(new Error("Connection refused"));
    cards.done = true;
    board.keepLiveUpdatesFlowing();
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cards.reconnect).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    if (action === "unmount") unmount();
    else await board.clearCache();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cards.reconnect).toHaveBeenCalledTimes(2);
  },
);
