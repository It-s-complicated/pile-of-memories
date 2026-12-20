import { createContext, tick, untrack } from "svelte";
import { useLiveQuery } from "@tanstack/svelte-db";
import type { FitViewOptions, Viewport } from "@xyflow/svelte";
import { prefersReducedMotion } from "svelte/motion";
import type { RemoteFormEnhanceInstance } from "$app/server";
import { page } from "$app/state";
import * as z from "zod";
import type { CaptureInput, Card, CardChanges, UpdateCardFormInput } from "./card";
import { createCardCollection, openCardCache } from "./card-collection";
import { setCardPersistence } from "./card-persistence";
import {
  captureMemory,
  deleteCard,
  getLiveCards,
  updateCard,
  updateCardPositions,
} from "./cards.remote";
import { openCapture, closeCapture } from "./capture-navigation";
import { DEFAULT_CARD_SIZE, reflowClusters } from "./cluster-layout";
import { showModal } from "./dialog";
import { getErrorMessage } from "./errors";
import type { IdeaDraft } from "./exploration";
import { getLiveThemes } from "./themes.remote";
import type { Theme } from "./themes";
import { getLiveLabels } from "./labels.remote";
import { MemoryFilters } from "./memory-filters.svelte";
import { cardToMemoryNode, type MemoryNode } from "./scene";

export const MIN_ZOOM = 0.1;
// SvelteKit ends a live stream cleanly (rather than erroring) when the server stops or a proxy
// closes the connection, and does not restart it. Retry on a short backoff so a restart does not
// leave the board permanently paused.
const RECONNECT_DELAY_MS = 5_000;
const RECONNECT_MAX_DELAY_MS = 60_000;
const VIEWPORT_STORAGE_KEY = "pile-of-memories-viewport";
const MODE_STORAGE_KEY = "pile-of-memories-mode";
const storedViewportSchema = z.object({
  cx: z.number(),
  cy: z.number(),
  zoom: z.number().min(MIN_ZOOM).max(1.5),
});
type StoredViewport = z.infer<typeof storedViewportSchema>;
type CardCache = Awaited<ReturnType<typeof createCardCollection>>;

function matchesPosition(a: Card["position"], b: Card["position"]): boolean {
  return a.x === b.x && a.y === b.y;
}

type ViewportController = {
  fit(options: FitViewOptions): Promise<boolean>;
  restore(viewport: Viewport): Promise<boolean>;
};

// Store the world-space center so resizing does not change the restored location.
function getStoredViewport(): StoredViewport | null {
  try {
    const parsed = storedViewportSchema.safeParse(
      JSON.parse(localStorage.getItem(VIEWPORT_STORAGE_KEY) ?? ""),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function initialBrowseMode(): boolean {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === "browse" || saved === "arrange") return saved === "browse";
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return window.matchMedia("(pointer: coarse)").matches;
}

export type BoardControls = {
  readonly browseMode: boolean;
  readonly archivedCount: number;
  readonly canOpenMemories: boolean;
  readonly canEditBoard: boolean;
  readonly canReorganize: boolean;
  readonly savingLayout: boolean;
  readonly layoutStale: boolean;
  showCardDialog(dialog: HTMLDialogElement): () => void;
  openExploration(id: string): void;
  openList(): void;
  closeList(): void;
  readonly listOpen: boolean;
  readonly activeCards: Card[];
  readonly filters: MemoryFilters;
  fitResults(): void;
  locateMemory(card: Card): void;
  openArchive(): void;
  openLabels(): void;
  openThemes(id?: string): void;
  readonly activeThemes: Theme[];
  readonly featuredTheme: Theme | undefined;
  readonly featuredIndex: number;
  changeFeaturedTheme(direction: -1 | 1): void;
  readonly themesReady: boolean;
  toggleBrowseMode(): void;
  previewLayout(): Promise<void>;
  cancelLayout(): Promise<void>;
  applyLayout(): Promise<void>;
};

export const [getBoardControls, setBoardControls] = createContext<BoardControls>();

export class BoardState implements BoardControls {
  readonly cardsQuery = getLiveCards();
  readonly themesQuery = getLiveThemes();
  themes = $derived(this.themesQuery.current ?? []);
  themesReady = $derived(this.themesQuery.ready);
  activeThemes = $derived(this.themes.filter((t) => t.status === "active"));
  themesOpen = $state(false);
  themeId = $state<string>();
  openThemes = (id?: string) => {
    this.themeId = id;
    this.themesOpen = true;
  };
  highlight = (theme: Theme) => {
    this.themesOpen = false;
    this.listOpen = false;
    this.themeId = theme.id;
    this.filters.reset(theme);
    this.fitResults();
  };
  fitResults = () => {
    if (this.listOpen || !this.filters.results.length || this.previewingLayout) return;
    this.#revealId = undefined;
    void this.viewportController?.fit({
      nodes: this.filters.results.map(({ id }) => ({ id })),
      padding: 0.25,
      maxZoom: 1,
    });
  };
  readonly labelsQuery = getLiveLabels();
  readonly storedViewport = getStoredViewport();
  #userId: string;
  #cache = $state.raw<CardCache>();
  #stopped = false;
  #reconnectAttempt = 0;
  #reconnectSnapshots:
    | [
        typeof this.cardsQuery.current,
        typeof this.labelsQuery.current,
        typeof this.themesQuery.current,
      ]
    | undefined;
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  #closeCache: (() => Promise<void>) | undefined;
  #opening: Promise<void> = Promise.resolve();
  #cacheToClear: CardCache | undefined;
  #localCards = useLiveQuery((q) =>
    this.#cache ? q.from({ card: this.#cache.collection }) : undefined,
  );
  #cards = $derived(this.#localCards.data ?? []);
  #layout = $state.raw<{
    moves: Map<string, Card["position"]>;
    before: Map<string, Card["position"]>;
    viewport: Viewport;
  }>();
  #cardDialogs = $state(0);
  dragging = $state(false);
  moving = $state(false);
  captureSaving = $state(false);
  #revealId = $state<string>();
  #noticeTimer: ReturnType<typeof setTimeout> | undefined;

  browseMode = $state(initialBrowseMode());
  cacheWarning = $state("");
  reconnecting = $state(false);
  vocabulary = $derived(this.labelsQuery.current ?? []);
  labelsReady = $derived(this.labelsQuery.ready);
  activeCards = $derived(this.#cards.filter((card) => !card.archived));
  readonly filters = new MemoryFilters(this);
  featuredTheme = $derived(
    this.activeThemes.find((theme) => theme.id === this.themeId) ??
      this.filters.themes[0] ??
      this.activeThemes[0],
  );
  featuredIndex = $derived(this.activeThemes.indexOf(this.featuredTheme));
  changeFeaturedTheme = (direction: -1 | 1) => {
    const themes = this.activeThemes;
    if (!themes.length) return;
    this.themeId = themes.at((this.featuredIndex + direction) % themes.length)?.id;
  };
  archivedCards = $derived(this.#cards.filter((card) => card.archived));
  // A publication can occupy a proposed slot. Invalidate Apply instead of
  // silently rearranging new cards or hiding one under an old preview.
  layoutStale = $derived.by(() => {
    const before = this.#layout?.before;
    if (!before) return false;
    return (
      this.activeCards.length !== before.size ||
      this.activeCards.some(({ id, position }) => {
        const expected = before.get(id);
        return !expected || !matchesPosition(position, expected);
      })
    );
  });
  // Overlay only reviewed moves on the live board. A new, removed or externally moved
  // card must never be rolled back by Cancel or repositioned by Apply.
  nodes = $derived<MemoryNode[]>(
    this.activeCards.map((card) => {
      const node = cardToMemoryNode(card);
      const move = this.layoutStale ? undefined : this.#layout?.moves.get(card.id);
      if (move) node.position = { ...move };
      return node;
    }),
  );
  viewport = $state<Viewport>({ x: 32, y: 32, zoom: 1 });
  viewportController = $state<ViewportController>();
  canvasWidth = $state(0);
  canvasHeight = $state(0);
  captureOpen = $derived(
    (page.shallow?.url ?? page.url).searchParams.get("action") === "new-memory",
  );
  boardReady = $derived(
    this.#localCards.isReady && (this.#cards.length > 0 || this.cardsQuery.ready),
  );
  memorySaved = $state(false);
  persistenceError = $state("");
  archiveOpen = $state(false);
  listOpen = $state(false);
  labelsOpen = $state(false);
  explorationSeedId = $state<string | null>(null);
  captureDraft = $state.raw<IdeaDraft>();
  archiveError = $state("");
  archiveBusy = $derived(updateCard.pending > 0 || deleteCard.pending > 0);
  savingLayout = $derived(updateCardPositions.pending > 0);
  reorganizeStatus = $state("");
  previewingLayout = $derived(!!this.#layout);
  archivedCount = $derived(this.archivedCards.length);
  canOpenMemories = $derived(this.boardReady && !this.previewingLayout);
  canEditBoard = $derived(!this.previewingLayout);
  canReorganize = $derived(this.canOpenMemories && !this.listOpen && this.nodes.length > 0);

  constructor(userId: string) {
    this.#userId = userId;
  }

  mount = (): (() => void) => {
    this.#opening = (async () => {
      try {
        const cache = await openCardCache(this.#userId);
        this.#cacheToClear = cache;
        this.#closeCache = () => cache.close();
        if (!this.#stopped) this.#cache = cache;
      } catch {
        if (this.#stopped) return;
        this.cacheWarning = "Local storage unavailable. Changes still save to the server.";
        const memory = await createCardCollection();
        this.#cacheToClear = memory;
        this.#closeCache = () => memory.collection.cleanup({ dependents: true });
        if (!this.#stopped) this.#cache = memory;
      }
    })();
    return () => {
      this.#stopped = true;
      clearTimeout(this.#noticeTimer);
      this.#cancelReconnect();
      void this.#opening.then(() => this.#closeCache?.()).catch(console.error);
    };
  };

  private async cacheResult(write: Promise<void> | undefined): Promise<void> {
    try {
      await write;
    } catch {
      this.cacheWarning = "Could not update the local cache. Server saves are unaffected.";
    }
  }

  syncCards = (): void => {
    // Defer reconciliation while Svelte Flow owns a drag's transient positions.
    if (this.dragging) return;
    const snapshot = this.cardsQuery.current;
    const target = this.#cache;
    if (snapshot && target && !this.#stopped) {
      untrack(() => void this.cacheResult(target.replace(snapshot)));
    }
  };

  clearCache = async (): Promise<void> => {
    this.#stopped = true;
    this.#cancelReconnect();
    await this.#opening;
    await this.#cacheToClear?.replace([]);
  };

  private requireOnline(): void {
    if (this.#stopped) throw new Error("The board is closed. Sign in again to save changes.");
    if (!navigator.onLine) throw new Error("Connect to the internet to save changes.");
  }

  saveCard = async (id: string, changes: CardChanges): Promise<void> => {
    this.requireOnline();
    const card = await updateCard({ id, changes });
    if (!this.#stopped) await this.cacheResult(this.#cache?.upsert([card]));
  };

  submitCard = async (
    form: RemoteFormEnhanceInstance<UpdateCardFormInput, Card>,
  ): Promise<boolean> => {
    this.requireOnline();
    // LISTEN/NOTIFY handles live updates; use the returned card for the local cache.
    if (!(await form.submit().updates())) return false;
    if (!this.#stopped && form.result) await this.cacheResult(this.#cache?.upsert([form.result]));
    return true;
  };

  removeCard = async (id: string): Promise<void> => {
    this.requireOnline();
    await deleteCard({ id });
    if (!this.#stopped) await this.cacheResult(this.#cache?.remove(id));
  };

  private async savePositions(
    positions: Parameters<typeof updateCardPositions>[0]["positions"],
    expectedBoard?: Parameters<typeof updateCardPositions>[0]["expectedBoard"],
  ): Promise<void> {
    this.requireOnline();
    const cards = await updateCardPositions({ positions, expectedBoard });
    if (!this.#stopped) await this.cacheResult(this.#cache?.upsert(cards));
  }

  toggleBrowseMode = (): void => {
    this.browseMode = !this.browseMode;
    try {
      localStorage.setItem(MODE_STORAGE_KEY, this.browseMode ? "browse" : "arrange");
    } catch {
      // The mode still works for this visit.
    }
  };

  openList = (): void => {
    this.listOpen = true;
  };
  closeList = (): void => {
    this.listOpen = false;
  };
  openLabels = (): void => {
    this.labelsOpen = true;
  };
  closeLabels = (): void => {
    this.labelsOpen = false;
  };
  openArchive = (): void => {
    this.archiveError = "";
    this.archiveOpen = true;
  };
  closeArchive = (): void => {
    this.archiveOpen = false;
  };
  openCapture = (): void => {
    this.persistenceError = "";
    this.captureDraft = undefined;
    void openCapture();
  };
  openExploration = (id: string): void => {
    if (!this.canOpenMemories || !this.activeCards.some((card) => card.id === id)) return;
    this.explorationSeedId = id;
  };
  closeExploration = (): void => {
    this.explorationSeedId = null;
  };
  captureIdea = (draft: IdeaDraft): void => {
    this.persistenceError = "";
    this.captureDraft = draft;
    void openCapture();
  };
  closeCapture = closeCapture;
  reconnectLabels = (): Promise<void> => this.labelsQuery.reconnect().catch(() => {});

  #reconnectQueries = (): Promise<PromiseSettledResult<void>[]> => {
    this.#reconnectSnapshots = [
      this.cardsQuery.current,
      this.labelsQuery.current,
      this.themesQuery.current,
    ];
    return Promise.allSettled([
      this.cardsQuery.reconnect(),
      this.labelsQuery.reconnect(),
      this.themesQuery.reconnect(),
    ]);
  };

  #cancelReconnect = (): void => {
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = undefined;
  };

  #scheduleReconnect = (): void => {
    if (this.#stopped || this.#reconnectTimer !== undefined) return;
    // Hide the paused notice on the first attempt; a later retry keeps it visible.
    this.reconnecting = this.#reconnectAttempt === 0;
    const delay = Math.min(
      RECONNECT_DELAY_MS * 2 ** this.#reconnectAttempt,
      RECONNECT_MAX_DELAY_MS,
    );
    this.#reconnectTimer = setTimeout(() => void this.#reclaimStreams(), delay);
  };

  async #reclaimStreams(): Promise<void> {
    this.#reconnectTimer = undefined;
    if (this.#stopped) return;
    this.#reconnectAttempt += 1;
    const results = await this.#reconnectQueries();
    if (this.#stopped) return;
    this.reconnecting = false;
    if (results.some(({ status }) => status === "rejected")) this.#scheduleReconnect();
  }

  /** Restarts SvelteKit's live streams after a clean end, such as a server restart. */
  keepLiveUpdatesFlowing = (): void => {
    const cards = this.cardsQuery.current;
    const labels = this.labelsQuery.current;
    const done = this.cardsQuery.done || this.labelsQuery.done || this.themesQuery.done;
    // A successful reconnect() only means the response body opened. Even ready stays
    // true for stale data, so wait for fresh snapshots from all streams before resetting.
    if (
      !done &&
      this.#reconnectSnapshots &&
      cards !== this.#reconnectSnapshots[0] &&
      labels !== this.#reconnectSnapshots[1] &&
      this.themesQuery.current !== this.#reconnectSnapshots[2] &&
      !this.themesQuery.error &&
      !this.cardsQuery.error &&
      !this.labelsQuery.error
    ) {
      this.#cancelReconnect();
      this.#reconnectAttempt = 0;
      this.#reconnectSnapshots = undefined;
      this.reconnecting = false;
    }
    // Snapshot reruns must not cancel the board's pending retry.
    if (done) this.#scheduleReconnect();
  };

  reconnect = async (): Promise<void> => {
    this.#cancelReconnect();
    this.#reconnectAttempt = 1;
    this.reconnecting = true;
    const results = await this.#reconnectQueries();
    if (this.#stopped) return;
    this.reconnecting = false;
    if (results.every(({ status }) => status === "fulfilled")) return;
    this.#reconnectAttempt = 1;
    this.#scheduleReconnect();
  };

  private focusCard(id: string, animate = false): void {
    // Pin both limits and interpolate linearly so long pans never change zoom.
    const { zoom } = this.viewport;
    void this.viewportController?.fit({
      nodes: [{ id }],
      minZoom: zoom,
      maxZoom: zoom,
      duration: animate && !prefersReducedMotion.current ? 420 : 0,
      interpolate: "linear",
    });
  }

  locateMemory = (card: Card): void => {
    // An explicit choice takes priority over a save waiting for the list to close.
    this.#revealId = undefined;
    this.listOpen = false;
    this.focusCard(card.id);
  };

  restoreArchived = async (id: string): Promise<void> => {
    this.archiveError = "";
    try {
      await this.saveCard(id, { archived: false });
    } catch (error) {
      this.archiveError = getErrorMessage(error);
    }
  };

  deleteArchived = async (id: string, title: string): Promise<void> => {
    if (!confirm(`Permanently delete “${title}”? This cannot be undone.`)) return;
    this.archiveError = "";
    try {
      await this.removeCard(id);
    } catch (error) {
      this.archiveError = getErrorMessage(error);
    }
  };

  addMemory = async (draft: Omit<CaptureInput, "position">): Promise<void> => {
    this.requireOnline();
    const { id } = await captureMemory({
      ...draft,
      position: {
        x:
          (this.canvasWidth / 2 - this.viewport.x) / this.viewport.zoom -
          DEFAULT_CARD_SIZE.width / 2,
        y:
          (this.canvasHeight / 2 - this.viewport.y) / this.viewport.zoom -
          DEFAULT_CARD_SIZE.height / 2,
      },
    });
    if (this.#stopped) return;
    this.#revealId = id;
    if (!this.previewingLayout) this.reorganizeStatus = "";
    this.memorySaved = true;
    clearTimeout(this.#noticeTimer);
    this.#noticeTimer = setTimeout(() => (this.memorySaved = false), 2500);
  };

  showCardDialog = (dialog: HTMLDialogElement): (() => void) => {
    const close = showModal(dialog);
    // Only the reveal effect should track this count, not the dialog attachment.
    untrack(() => {
      this.#cardDialogs += 1;
    });
    return () => {
      close();
      untrack(() => {
        this.#cardDialogs -= 1;
      });
    };
  };

  // The live snapshot can precede the command response. Wait for both, and for
  // Svelte Flow to measure the published node, without ever staging a local card.
  revealCapture = (): void => {
    const id = this.#revealId;
    if (
      !id ||
      this.#stopped ||
      this.previewingLayout ||
      this.#cardDialogs ||
      this.dragging ||
      this.moving ||
      this.captureSaving ||
      this.captureOpen ||
      this.explorationSeedId ||
      this.listOpen ||
      this.archiveOpen ||
      this.labelsOpen ||
      this.themesOpen ||
      (page.shallow?.url ?? page.url).searchParams.get("memory")
    )
      return;
    const node = this.nodes.find((node) => node.id === id);
    if (!node?.measured?.width || !node.measured.height || !this.viewportController) return;
    this.#revealId = undefined;
    this.focusCard(id, true);
  };

  saveMovedCards = async ({ nodes: movedNodes }: { nodes: MemoryNode[] }): Promise<void> => {
    this.persistenceError = "";
    this.reorganizeStatus = "";
    this.dragging = false;
    try {
      await this.savePositions(movedNodes.map(({ id, position }) => ({ id, position })));
    } catch (error) {
      this.persistenceError = getErrorMessage(error);
      this.nodes = this.activeCards.map(cardToMemoryNode);
      void this.cardsQuery.reconnect().catch(() => {});
    }
  };

  previewLayout = async (): Promise<void> => {
    this.persistenceError = "";
    if (!this.canReorganize) return;
    const moves = new Map<string, Card["position"]>();
    const current = new Map(this.nodes.map(({ id, position }) => [id, { ...position }]));
    const preview = reflowClusters(this.nodes);
    for (const node of preview) {
      const before = current.get(node.id)!;
      if (!matchesPosition(before, node.position)) {
        moves.set(node.id, { ...node.position });
      }
    }
    if (!moves.size) {
      this.reorganizeStatus = "The board is already organized by similarity.";
      return;
    }
    this.#layout = { moves, before: current, viewport: { ...this.viewport } };
    this.reorganizeStatus = "Previewing related memories. Apply or cancel.";
    await tick();
    await this.viewportController?.fit({ padding: 0.2, maxZoom: 1 });
  };

  cancelLayout = async (): Promise<void> => {
    if (!this.#layout) return;
    // Keep reveal deferred until the previous viewport has actually been restored.
    await this.viewportController?.restore(this.#layout.viewport);
    this.#layout = undefined;
    this.reorganizeStatus = "";
  };

  applyLayout = async (): Promise<void> => {
    if (!this.#layout) return;
    if (this.layoutStale) return;
    const { moves, before } = this.#layout;
    const positions = Array.from(moves, ([id, position]) => ({ id, position }));
    const expectedBoard = Array.from(before, ([id, position]) => ({ id, position }));
    this.persistenceError = "";
    try {
      await this.savePositions(positions, expectedBoard);
      this.#layout = undefined;
      this.reorganizeStatus = "";
      this.saveViewport(undefined, this.viewport);
    } catch (error) {
      this.persistenceError = getErrorMessage(error);
      await this.cancelLayout();
      void this.cardsQuery.reconnect().catch(() => {});
    }
  };

  saveViewport = (_event: unknown, nextViewport: Viewport): void => {
    this.moving = false;
    if (this.previewingLayout) return;
    const stored = {
      cx: (this.canvasWidth / 2 - nextViewport.x) / nextViewport.zoom,
      cy: (this.canvasHeight / 2 - nextViewport.y) / nextViewport.zoom,
      zoom: nextViewport.zoom,
    };
    localStorage.setItem(VIEWPORT_STORAGE_KEY, JSON.stringify(stored));
  };
}

export function createBoardControls(userId: string): BoardState {
  const board = new BoardState(userId);
  setBoardControls(board);
  setCardPersistence({
    browse: () => board.browseMode,
    save: board.submitCard,
    update: board.saveCard,
    delete: board.removeCard,
  });
  return board;
}
