import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Card, CaptureInput } from "./card";
import { cardToMemoryNode } from "./scene";
import { getNodesBounds, getViewportForBounds } from "@xyflow/svelte";

const { cards, themes, labels, local, capture, move } = vi.hoisted(() => {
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
    themes: query(),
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
vi.mock("./themes.remote", () => ({ getLiveThemes: () => themes }));
vi.mock("./labels.remote", () => ({ getLiveLabels: () => labels }));
vi.mock("./capture-navigation", () => ({ openCapture: vi.fn(), closeCapture: vi.fn() }));
vi.mock("./card-collection", () => ({
  openCardCache: async () => ({ close: vi.fn(), replace: vi.fn() }),
}));
vi.mock("$app/state", () => ({ page: { url: new URL("https://memories.example.com") } }));
vi.mock("@tanstack/svelte-db", () => ({
  useLiveQuery: () => local,
}));
// Node resolves Svelte's server MediaQuery, which ignores window.matchMedia.
vi.mock("svelte/reactivity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("svelte/reactivity")>()),
  MediaQuery: class {
    constructor(query: string) {
      this.current = globalThis.window?.matchMedia(query).matches ?? false;
    }
    current: boolean;
  },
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
  for (const query of [cards, labels, themes]) {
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
  board.canvasWidth = 1000;
  board.canvasHeight = 600;
  const initial = { x: 100, y: 50, zoom: 0.5 };
  board.viewport = { ...initial };
  board.viewportController = {
    async fit({ nodes, minZoom = 0.1, maxZoom = 1.5, padding = 0.1 }) {
      const targets = board.nodes.filter((n) => !nodes || nodes.some((t) => t.id === n.id));
      board.viewport = getViewportForBounds(
        getNodesBounds(targets),
        board.canvasWidth,
        board.canvasHeight,
        minZoom,
        maxZoom,
        padding,
      );
      return true;
    },
    async restore(viewport) {
      board.viewport = { ...viewport };
      return true;
    },
  };
  return { board, initial };
}

// Svelte Flow writes measured dimensions through bind:nodes after rendering.
function measure(board: BoardState) {
  board.nodes = board.nodes.map((node) => ({ ...node, measured: { width: 320, height: 360 } }));
}

function expectVisible(board: BoardState, card: Card) {
  const { x, y, zoom } = board.viewport;
  expect(zoom).toBe(0.5);
  expect(x + card.position.x * zoom).toBeGreaterThanOrEqual(0);
  expect(y + card.position.y * zoom).toBeGreaterThanOrEqual(0);
  expect(x + (card.position.x + 320) * zoom).toBeLessThanOrEqual(board.canvasWidth);
  expect(y + (card.position.y + 360) * zoom).toBeLessThanOrEqual(board.canvasHeight);
}

it("saves raw Markdown and a viewport fallback, without labels, local placement or preview", async () => {
  labels.ready = false;
  const { board, initial } = withViewport();
  const draft = { id: "capture", body: "    code  \n" };
  capture.mockRejectedValueOnce(new Error("Database unavailable"));
  await expect(board.addMemory(draft)).rejects.toThrow("Database unavailable");
  expect(board.memorySaved).toBe(false);
  await board.addMemory(draft);
  expect(capture).toHaveBeenLastCalledWith({ ...draft, position: { x: 640, y: 390 } });
  expect(board.nodes).toEqual([]);
  expect(board.previewingLayout).toBe(false);
  expect(board.viewport).toEqual(initial);
  expect(board.memorySaved).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(board.memorySaved).toBe(false);
});

it("reveals the measured card once in its originating tab, after dialogs and gestures", async () => {
  const { board, initial } = withViewport();
  const other = withViewport();
  const saved = memory("saved", 4000);
  await board.addMemory({ id: saved.id, body: saved.body });
  local.data = [saved];
  board.revealCapture();
  expect(board.viewport).toEqual(initial);
  measure(other.board);
  other.board.revealCapture();
  expect(other.board.viewport).toEqual(initial);
  measure(board);
  const close = board.showCardDialog({ showModal() {}, close() {} } as HTMLDialogElement);
  board.revealCapture();
  expect(board.viewport).toEqual(initial);
  close();
  board.dragging = true;
  board.revealCapture();
  expect(board.viewport).toEqual(initial);
  board.dragging = false;
  board.moving = true;
  board.revealCapture();
  expect(board.viewport).toEqual(initial);
  board.moving = false;
  board.revealCapture();
  expectVisible(board, saved);
  board.viewport = { ...initial };
  board.revealCapture();
  expect(board.viewport).toEqual(initial);
});

it("reveals only the latest save, even when it publishes before acknowledgement", async () => {
  const { board, initial } = withViewport();
  await board.addMemory({ id: "older", body: "First" });
  const ack = Promise.withResolvers<{ id: string }>();
  capture.mockReturnValueOnce(ack.promise);
  const latest = memory("newer", 4000);
  const saving = board.addMemory({ id: latest.id, body: latest.body });
  local.data = [latest];
  measure(board);
  board.revealCapture();
  expect(board.viewport).toEqual(initial);
  ack.resolve({ id: latest.id });
  await saving;
  board.openList();
  local.data = [memory("older", 200), latest];
  measure(board);
  board.revealCapture();
  expect(board.viewport).toEqual(initial);
  board.closeList();
  board.revealCapture();
  expectVisible(board, latest);
});

it("keeps the chosen memory in view when a capture from List publishes later", async () => {
  const chosen = memory("chosen", 2600);
  const incoming = memory("incoming", -2500);
  local.data = [chosen];
  const { board } = withViewport();
  measure(board);
  board.openList();
  await board.addMemory({ id: incoming.id, body: incoming.body });
  board.locateMemory(chosen);
  local.data = [chosen, incoming];
  board.nodes = local.data.map(cardToMemoryNode);
  measure(board);
  board.revealCapture();
  expectVisible(board, chosen);
});

it("keeps a wide catalog open while locating, fitting, and revealing a new memory", async () => {
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({ matches: query.includes("min-width") }),
  });
  const chosen = memory("chosen", 2600);
  const incoming = memory("incoming", -2500);
  local.data = [chosen];
  const { board } = withViewport();
  measure(board);
  expect(board.browseMode).toBe(false);
  board.openList();
  expect(board.browseMode).toBe(true);
  board.locateMemory(chosen);
  expectVisible(board, chosen);
  expect(board.listOpen).toBe(true);
  await board.addMemory({ id: incoming.id, body: incoming.body });
  local.data = [chosen, incoming];
  board.nodes = local.data.map(cardToMemoryNode);
  measure(board);
  board.revealCapture();
  expectVisible(board, incoming);
  expect(board.listOpen).toBe(true);
  board.fitResults();
  for (const card of local.data) {
    const { x, zoom } = board.viewport;
    expect(x + card.position.x * zoom).toBeGreaterThanOrEqual(0);
    expect(x + (card.position.x + 320) * zoom).toBeLessThanOrEqual(board.canvasWidth);
  }
  expect(board.listOpen).toBe(true);
  board.closeList();
  expect(board.browseMode).toBe(false);
  expect(move).not.toHaveBeenCalled();
});

it("invalidates overlapping previews and reveals the newly published card only after Cancel", async () => {
  const kept = memory("kept");
  local.data = [kept, memory("moved", 1600)];
  const { board } = withViewport();
  await board.addMemory({ id: "incoming", body: "Memory" });
  await board.previewLayout();
  const preview = { ...board.viewport };
  const proposed = board.nodes[0].position;
  const incoming = { ...memory("incoming"), position: proposed };
  local.data = [kept, incoming];
  expect(board.layoutStale).toBe(true);
  expect(board.nodes.map(({ position }) => position)).toEqual([kept.position, proposed]);
  await board.applyLayout();
  expect(board.previewingLayout).toBe(true);
  measure(board);
  board.revealCapture();
  expect(board.viewport).toEqual(preview);
  await board.cancelLayout();
  expect(board.nodes.map(({ id }) => id)).toEqual(["kept", "incoming"]);
  measure(board);
  board.revealCapture();
  expectVisible(board, incoming);
});

it.each(["apply", "failure"])("guards manual layout %s with the reviewed board", async (action) => {
  const kept = memory("kept");
  local.data = [kept];
  const { board, initial } = withViewport();
  await board.previewLayout();
  const position = board.nodes[0].position;
  if (action === "failure") move.mockRejectedValueOnce(new Error("Layout save failed"));
  else
    move.mockImplementationOnce(async ({ positions }) => {
      local.data = [{ ...kept, position: positions[0].position }];
      return local.data;
    });
  await board.applyLayout();
  expect(board.previewingLayout).toBe(false);
  if (action === "apply") expect(board.nodes[0].position).toEqual(position);
  else {
    expect(board.nodes[0].position).toEqual(kept.position);
    expect(board.viewport).toEqual(initial);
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

it("resets backoff only after all streams yield fresh snapshots", async () => {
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
  themes.current = [];
  board.keepLiveUpdatesFlowing();

  cards.done = true;
  board.keepLiveUpdatesFlowing();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(cards.reconnect).toHaveBeenCalledTimes(3);
});

it.each(["cards", "labels", "themes"] as const)(
  "keeps retry deadlines while the other stream updates and %s has ended",
  async (endedStream) => {
    const board = new BoardState("owner");
    const ended = { cards, labels, themes }[endedStream];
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

it("cancels a pending retry when all streams recover", async () => {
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
  themes.current = [];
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

it("frames the highlighted memories without moving any cards and clears the highlight", () => {
  const target = memory("river", 3800);
  const other = memory("hill", -2500);
  local.data = [target, other];
  const theme = {
    id: "season",
    title: "Winter",
    body: "",
    updatedAt: 1,
    status: "active" as const,
    cardIds: [target.id],
    excludedIds: [],
    pending: null,
  };
  themes.current = [theme];
  const { board } = withViewport();
  measure(board);
  board.highlight(theme);
  const { x, y, zoom } = board.viewport;
  expect(x + target.position.x * zoom).toBeGreaterThanOrEqual(0);
  expect(x + (target.position.x + 320) * zoom).toBeLessThanOrEqual(board.canvasWidth);
  expect(y + target.position.y * zoom).toBeGreaterThanOrEqual(0);
  expect(y + (target.position.y + 360) * zoom).toBeLessThanOrEqual(board.canvasHeight);
  expect(board.nodes.map((n) => n.position)).toEqual([
    { x: 3800, y: 800 },
    { x: -2500, y: 800 },
  ]);
  board.openList();
  expect(board.filters.results).toEqual([target]);
  board.filters.reset();
  expect(board.filters.results).toEqual([target, other]);
  expect(move).not.toHaveBeenCalled();
});

function activeTheme(title: string, cardIds: string[]) {
  return {
    id: crypto.randomUUID(),
    title,
    body: "",
    status: "active" as const,
    cardIds,
    excludedIds: [],
    pending: null,
    updatedAt: 1,
  };
}

it("shares overlapping themes, text, type and label filters across views without moving cards", () => {
  const idea = { ...memory("idea"), title: "City walks", kind: "idea" as const, topics: ["Maps"] };
  const walk = { ...memory("walk"), title: "City square", tags: ["Maps"] };
  const hill = { ...memory("hill"), title: "Hill" };
  const hidden = { ...memory("archived"), archived: true };
  local.data = [idea, walk, hill, hidden];
  const places = activeTheme("Places", [walk.id, idea.id]);
  const routes = activeTheme("Routes", [walk.id, hill.id]);
  themes.current = [places, routes];
  const { board, initial } = withViewport();
  board.filters.toggleTheme(places.id);
  board.filters.toggleTheme(routes.id);
  board.filters.update({ sort: "title-asc", tags: ["Maps"] });
  board.filters.search = "CITY";
  board.openList();
  expect(board.filters.results).toEqual([walk, idea]);
  board.filters.update({ kinds: ["idea"] });
  board.closeList();
  expect(board.filters.results).toEqual([idea]);
  expect(board.viewport).toEqual(initial);
  expect(board.nodes.map((node) => node.id)).toEqual(["idea", "walk", "hill"]);
  board.filters.reset();
  expect(board.filters.results).toEqual([walk, idea, hill]);
  expect(move).not.toHaveBeenCalled();
});

it("restores selections without the query and ignores missing or inactive choices", () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key),
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  const a = { ...memory("a"), title: "Morning", tags: ["Light"] };
  const b = { ...memory("b"), title: "Evening", tags: ["Night"] };
  local.data = [a, b];
  const days = activeTheme("Daylight", [a.id]);
  const other = activeTheme("Hours", [b.id]);
  themes.current = [days, other];
  const { board } = withViewport();
  board.filters.search = "absent";
  board.filters.update({ themeIds: [days.id], tags: ["Light"] });
  expect(board.filters.results).toEqual([]);
  expect(withViewport().board.filters.results).toEqual([a]);
  local.data = [{ ...a, tags: [] }, b];
  themes.current = [
    { ...days, status: "hidden" },
    { ...other, status: "proposed" },
  ];
  const restored = withViewport().board;
  expect(restored.activeThemes).toEqual([]);
  expect(restored.filters.count).toBe(0);
  expect(restored.filters.results).toEqual(local.data);
});

it("can clear an empty theme selection even if storage is blocked", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => "{",
    setItem: () => {
      throw new Error("storage blocked");
    },
  });
  const empty = activeTheme("No linked memories yet", []);
  themes.current = [empty];
  local.data = [memory("a")];
  const { board, initial } = withViewport();
  board.filters.toggleTheme(empty.id);
  board.fitResults();
  expect(board.viewport).toEqual(initial);
  expect(board.filters.results).toEqual([]);
  board.filters.reset();
  expect(board.filters.results).toEqual(local.data);
});
