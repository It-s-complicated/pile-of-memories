<script module lang="ts">
  const STORAGE_KEY = "pile-of-memories-list-settings";
  const dateFormatter = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" });
</script>

<script lang="ts">
  import type { Theme } from "#lib/themes.js";
  import { cardKindLabels } from "#lib/card.js";
  import {
    memoryListSettingsSchema,
    sortAndFilterCards,
    type Card,
    type MemoryListSettings,
  } from "#lib/card.js";
  import { canonicalizeLabels } from "#lib/labels.js";
  import { parseMarkdown } from "#lib/markdown.js";
  import { showModal } from "#lib/dialog.js";
  import { getPrimaryTagAccent, getTopicTagColor } from "#lib/scene.js";
  import MemoryMarkdown from "./MemoryMarkdown.svelte";

  interface Props {
    cards: Card[];
    themes: Theme[];
    onclose: () => void;
    onlocate: (card: Card) => void;
  }

  const defaultSettings = {
    sort: "updated-desc",
    kinds: [],
    themeIds: [],
    tags: [],
  } satisfies MemoryListSettings;
  let { cards, themes, onclose, onlocate }: Props = $props();
  let stored = $state<MemoryListSettings>(getStoredSettings());
  let search = $state("");
  let availableTags = $derived(
    canonicalizeLabels(cards.flatMap((card) => [...card.tags, ...card.topics]))
      .toSorted((a, b) => a.localeCompare(b)),
  );
  // Stale filters for merged labels or hidden themes must not hide every result.
  let selectedThemes = $derived(themes.filter((theme) => stored.themeIds.includes(theme.id)));
  let members = $derived(new Set(selectedThemes.flatMap((theme) => theme.cardIds)));
  let settings = $derived.by(() => {
    const selected = new Set(stored.tags.map((tag) => tag.toLowerCase()));
    return {
      ...stored,
      tags: availableTags.filter((tag) => selected.has(tag.toLowerCase())),
      themeIds: selectedThemes.map((theme) => theme.id),
    };
  });
  let visibleCards = $derived(sortAndFilterCards(
    selectedThemes.length ? cards.filter((card) => members.has(card.id)) : cards, settings, search,
  ));

  function toggleTheme(id: string) {
    saveSettings({
      ...settings,
      themeIds: settings.themeIds.includes(id)
        ? settings.themeIds.filter((value) => value !== id)
        : [...settings.themeIds, id],
    });
  }

  function getStoredSettings(): MemoryListSettings {
    try {
      const parsed = memoryListSettingsSchema.safeParse(
        JSON.parse(localStorage.getItem(STORAGE_KEY) ?? ""),
      );
      return parsed.success ? parsed.data : defaultSettings;
    } catch {
      return defaultSettings;
    }
  }

  function saveSettings(next: MemoryListSettings): void {
    stored = next;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }

  function changeSort(event: Event & { currentTarget: HTMLSelectElement }): void {
    saveSettings({
      ...settings,
      sort: event.currentTarget.value as MemoryListSettings["sort"],
    });
  }

  function toggleTag(tag: string): void {
    saveSettings({
      ...settings,
      tags: settings.tags.includes(tag)
        ? settings.tags.filter((value) => value !== tag)
        : [...settings.tags, tag],
    });
  }

  function toggleKind(kind: string): void {
    saveSettings({
      ...settings,
      kinds: settings.kinds.includes(kind as Card["kind"])
        ? settings.kinds.filter((value) => value !== kind)
        : [...settings.kinds, kind as Card["kind"]],
    });
  }
</script>

<dialog
  class="memory-dialog list-dialog"
  aria-labelledby="memory-list-title"
  {onclose}
  {@attach showModal}
>
  <form method="dialog">
    <header>
      <h2 id="memory-list-title">Memory list</h2>
      <p>{visibleCards.length} of {cards.length} memories</p>
    </header>

    <div class="list-controls">
      <label class="memory-field">
        <span>Search</span>
        <input
          type="search"
          placeholder="Title, text, tag or topic"
          bind:value={search}
          onkeydown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
        />
      </label>
      <label class="memory-field">
        <span>Sort</span>
        <select value={settings.sort} onchange={changeSort}>
          <option value="updated-desc">Recently updated</option>
          <option value="updated-asc">Least recently updated</option>
          <option value="created-desc">Newest created</option>
          <option value="created-asc">Oldest created</option>
          <option value="title-asc">Title A–Z</option>
          <option value="title-desc">Title Z–A</option>
        </select>
      </label>

      <fieldset>
        <legend>Filter by kind · matches any</legend>
        <div class="tag-filters">
          {#each Object.entries(cardKindLabels) as [kind, label] (kind)}
            <label>
              <input
                type="checkbox"
                checked={settings.kinds.includes(kind as Card["kind"])}
                onchange={() => toggleKind(kind)}
              />
              <span>{label}</span>
            </label>
          {/each}
        </div>
      </fieldset>

      {#if availableTags.length}
        <fieldset>
          <legend>Filter by tag or topic · matches any</legend>
          <div class="tag-filters">
            {#each availableTags as tag (tag.toLowerCase())}
              <label>
                <input
                  type="checkbox"
                  checked={settings.tags.includes(tag)}
                  onchange={() => toggleTag(tag)}
                />
                <span>{tag}</span>
              </label>
            {/each}
          </div>
        </fieldset>
      {/if}
      {#if themes.length}
        <fieldset>
          <legend>Living Themes · matches any</legend>
          <div class="tag-filters">
            {#each themes as theme (theme.id)}
              <label>
                <input
                  type="checkbox"
                  checked={settings.themeIds.includes(theme.id)}
                  onchange={() => toggleTheme(theme.id)}
                />
                <span>{theme.title}</span>
              </label>
            {/each}
          </div>
        </fieldset>
      {/if}
    </div>

    {#if visibleCards.length}
      <ol class="memory-list">
        {#each visibleCards as card (card.id)}
          <li>
            <details>
              <summary>
                <span class="summary-layout">
                  <span class="memory-summary">
                    <strong>{card.title}</strong>
                    <span>
                      <span class="memory-kind">{cardKindLabels[card.kind]}</span>
                      Updated <time datetime={card.updatedAt}>{dateFormatter.format(new Date(card.updatedAt))}</time>
                      · Created <time datetime={card.createdAt}>{dateFormatter.format(new Date(card.createdAt))}</time>
                    </span>
                  </span>
                  {#if card.tags.length || card.topics.length}
                    <span class="memory-tags" aria-label={`Tags for ${card.title}`}>
                      {#each card.tags as tag (tag.toLowerCase())}
                        <span class="primary" style:--tag-color={getPrimaryTagAccent(tag)}>{tag}</span>
                      {/each}
                      {#each card.topics as topic (topic.toLowerCase())}
                        <span style:--tag-color={getTopicTagColor(topic)}>{topic}</span>
                      {/each}
                    </span>
                  {/if}
                </span>
              </summary>
              <div class="memory-body">
                {#if card.body}
                  <div class="markdown"><MemoryMarkdown parsed={parseMarkdown(card.body)} /></div>
                {:else}
                  <p class="empty-body">No body text.</p>
                {/if}
                <button type="button" class="secondary-button" onclick={() => onlocate(card)}>
                  Locate on board
                </button>
              </div>
            </details>
          </li>
        {/each}
      </ol>
    {:else}
      <p class="empty-list">
        {cards.length ? "No memories match your search or filters." : "No memories yet."}
      </p>
    {/if}

    <footer>
      {#if search || selectedThemes.length || settings.tags.length || settings.kinds.length}
        <button
          type="button"
          class="clear-filters"
          onclick={() => {
            search = "";
            saveSettings({ ...settings, tags: [], kinds: [], themeIds: [] });
          }}
        >Clear filters</button>
      {/if}
      <button type="submit" class="card-button">Done</button>
    </footer>
  </form>
</dialog>

<style>
  .memory-dialog.list-dialog {
    width: min(68rem, calc(100vw - 2rem));
    height: calc(100vh - 2rem);
  }

  .memory-dialog.list-dialog form {
    box-sizing: border-box;
    grid-template-rows: auto auto 1fr auto;
    height: 100%;
  }

  .memory-dialog.list-dialog .memory-list,
  .memory-dialog.list-dialog .empty-list {
    min-height: 0;
    overflow: auto;
  }

  header {
    display: flex;
    align-items: end;
    justify-content: space-between;
    gap: 1rem;
  }

  header p {
    font-family: var(--font-label);
    font-size: 0.68rem;
    letter-spacing: 0.08em;
    color: var(--muted);
  }

  .list-controls {
    max-height: 45dvh;
    overflow: auto;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(12rem, 0.6fr) 1fr;
    align-items: start;
    gap: 1rem;
  }

  .list-controls fieldset:nth-of-type(n+2) {
    grid-column: 1 / -1;
  }

  .memory-field select {
    background: var(--paper);
  }

  .tag-filters input:focus-visible,
  button:focus-visible {
    outline: 2px solid color-mix(in oklch, var(--theme-ink) 55%, var(--paper));
    outline-offset: 2px;
  }

  fieldset {
    min-width: 0;
    margin: 0;
    border: 1px solid var(--hairline);
    border-radius: 3px;
    padding: 0.55rem 0.7rem 0.7rem;
  }

  legend {
    padding: 0 0.35rem;
  }

  .tag-filters {
    max-height: 20dvh;
    overflow: auto;
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem 0.8rem;
  }

  .tag-filters label {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    cursor: pointer;
    font-size: 0.68rem;
  }

  .tag-filters input {
    accent-color: var(--theme-ink);
  }

  .clear-filters {
    border: 0;
    padding: 0;
    color: var(--theme-ink);
    background: transparent;
    cursor: pointer;
    font-size: 0.68rem;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .memory-list {
    margin: 0;
    border-block-start: 1px solid var(--hairline);
    padding: 0;
    list-style: none;
  }

  .memory-list > li {
    padding: 0;
  }

  .memory-list > li + li {
    border-top: 1px solid var(--hairline);
  }

  summary {
    padding: 0.9rem 0.15rem;
    cursor: pointer;
  }

  summary:hover,
  details[open] > summary {
    background: var(--ink-tint);
  }

  summary:focus-visible {
    outline: 2px solid color-mix(in oklch, var(--theme-ink) 55%, var(--paper));
    outline-offset: -2px;
  }

  .summary-layout {
    display: inline-grid;
    grid-template-columns: minmax(12rem, 0.8fr) minmax(16rem, 1.2fr);
    align-items: center;
    width: calc(100% - 1.5rem);
    gap: 1.25rem;
    margin-left: 0.35rem;
    vertical-align: middle;
  }

  .memory-summary {
    display: grid;
  }

  .memory-summary strong {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 600;
  }

  .memory-summary > span {
    margin-top: 0.3rem;
    font-family: var(--font-label);
    font-size: 0.65rem;
    letter-spacing: 0.04em;
    color: var(--muted);
  }

  .memory-kind {
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--theme-ink);
  }

  .memory-tags {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.35rem;
  }

  .memory-tags > span {
    border: 1px solid color-mix(in oklch, var(--tag-color) 55%, var(--paper));
    border-radius: 2px;
    padding: 0.25rem 0.4rem;
    font-family: var(--font-label);
    font-size: 0.65rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--tag-color);
  }

  .memory-tags > span.primary {
    border-color: transparent;
    color: var(--paper);
    background: var(--tag-color);
  }

  .memory-body {
    display: grid;
    gap: 1rem;
    border-top: 1px solid var(--hairline);
    padding: 1rem 1.6rem 1.25rem;
  }

  .markdown {
    max-width: 75ch;
    overflow-wrap: anywhere;
    font-size: 0.86rem;
    line-height: 1.5;
  }

  .markdown :global(:first-child) {
    margin-top: 0;
  }

  .markdown :global(:last-child) {
    margin-bottom: 0;
  }

  .markdown :global(a) {
    color: var(--theme-ink);
  }

  .markdown :global(pre),
  .markdown :global(code) {
    font-family: var(--font-label);
    font-size: 0.68rem;
  }

  .markdown :global(pre) {
    overflow: auto;
    border: 1px solid var(--hairline);
    border-radius: 3px;
    padding: 0.5rem;
    background: var(--ink-tint);
  }

  .memory-body > button {
    justify-self: end;
  }

  .empty-body {
    margin: 0;
    color: var(--muted);
  }

  .empty-list {
    display: grid;
    min-height: 12rem;
    margin: 0;
    place-items: center;
    color: var(--muted);
  }

  @media (max-width: 640px) {
    .memory-dialog.list-dialog {
      width: 100vw;
      max-width: none;
      height: 100dvh;
      max-height: none;
      margin: 0;
      border: 0;
      border-radius: 0;
    }

    header {
      align-items: start;
    }

    .memory-dialog.list-dialog form {
      height: auto;
      min-height: 100%;
    }

    .list-controls,
    .summary-layout {
      grid-template-columns: 1fr;
    }

    .memory-tags {
      justify-content: flex-start;
    }

    .memory-body {
      padding-inline: 1rem;
    }
  }
</style>
