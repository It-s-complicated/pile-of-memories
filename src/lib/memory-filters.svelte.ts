import {
  cardKindLabels,
  memoryListSettingsSchema,
  sortAndFilterCards,
  type Card,
  type MemoryListSettings,
} from "./card";
import { canonicalizeLabels } from "./labels";
import type { Theme } from "./themes";

const STORAGE_KEY = "pile-of-memories-list-settings";

function readSettings(): MemoryListSettings {
  try {
    const saved = memoryListSettingsSchema.safeParse(
      JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"),
    );
    if (saved.success) return saved.data;
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return { sort: "updated-desc", kinds: [], tags: [], themeIds: [] };
}

type Source = { activeCards: Card[]; activeThemes: Theme[] };

/** One selection for both views. Search text stays in this tab. */
export class MemoryFilters {
  #source: Source;
  #saved = $state.raw(readSettings());
  search = $state("");

  constructor(source: Source) {
    this.#source = source;
  }

  availableTags = $derived.by(() =>
    canonicalizeLabels(
      this.#source.activeCards.flatMap((card) => [...card.tags, ...card.topics]),
    ).toSorted((a, b) => a.localeCompare(b)),
  );
  themes = $derived.by(() =>
    this.#source.activeThemes.filter((t) => this.#saved.themeIds.includes(t.id)),
  );
  // A merged label or hidden theme must not leave the owner with an invisible filter.
  settings = $derived.by(() => {
    const keys = new Set(this.#saved.tags.map((tag) => tag.toLowerCase()));
    return {
      sort: this.#saved.sort,
      kinds: this.#saved.kinds,
      tags: this.availableTags.filter((tag) => keys.has(tag.toLowerCase())),
      themeIds: this.themes.map((t) => t.id),
    };
  });
  labels = $derived([
    ...this.settings.kinds.map((kind) => cardKindLabels[kind]),
    ...this.settings.tags,
    ...this.themes.map((theme) => theme.title),
  ]);
  count = $derived(this.labels.length + Number(!!this.search.trim()));
  results = $derived.by(() => {
    const cards = this.#source.activeCards;
    const members = new Set(this.themes.flatMap((theme) => theme.cardIds));
    return sortAndFilterCards(
      this.themes.length ? cards.filter((card) => members.has(card.id)) : cards,
      this.settings,
      this.search,
    );
  });
  matchIds = $derived(this.count ? new Set(this.results.map((card) => card.id)) : undefined);

  update(change: Partial<MemoryListSettings>) {
    this.#saved = { ...this.#saved, ...change };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.#saved));
    } catch {
      // Filtering still works for this visit.
    }
  }

  toggleTheme(id: string) {
    this.update({ themeIds: toggled(this.settings.themeIds, id) });
  }

  reset(theme?: Theme) {
    this.search = "";
    this.update({ kinds: [], tags: [], themeIds: theme ? [theme.id] : [] });
  }
}

export function toggled<T extends string>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
}
