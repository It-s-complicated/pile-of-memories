<script module lang="ts">
  const dateFormatter = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" });
</script>

<script lang="ts">
  import { tick } from "svelte";
  import { getBoardControls } from "#lib/board-controls.svelte.js";
  import { cardKindLabels, type Card, type MemoryListSettings } from "#lib/card.js";
  import { parseMarkdown } from "#lib/markdown.js";
  import { getPrimaryTagAccent, getTopicTagColor } from "#lib/scene.js";
  import MemoryMarkdown from "./MemoryMarkdown.svelte";

  const board = getBoardControls();
  const filters = board.filters;
  let search: HTMLInputElement;

  async function locate(card: Card) {
    board.locateMemory(card);
    // Let Svelte remove inert before handing keyboard focus to the card.
    await tick();
    document.getElementById(`board-memory-${card.id}`)?.focus({ preventScroll: true });
  }
</script>

<section class="catalog" aria-label="Memory list">
  <header>
    <h2>Memory list</h2>
    <label class="memory-field">
      <input bind:this={search} type="search" aria-label="Search memories" placeholder="Search title, text, tag or topic" bind:value={filters.search} />
    </label>
    <label class="memory-field">
      <select aria-label="Sort memories" value={filters.settings.sort} onchange={(e) => filters.update({sort: e.currentTarget.value as MemoryListSettings["sort"]})}>
        <option value="updated-desc">Recently updated</option>
        <option value="updated-asc">Least recently updated</option>
        <option value="created-desc">Newest created</option>
        <option value="created-asc">Oldest created</option>
        <option value="title-asc">Title A–Z</option>
        <option value="title-desc">Title Z–A</option>
      </select>
    </label>
  </header>

  {#if filters.results.length}
      <ol class="memory-list">
        {#each filters.results as card (card.id)}
          {@const memberships = board.activeThemes.filter((theme) => theme.cardIds.includes(card.id))}
          <li>
            <details
              name={board.splitList ? "catalog" : undefined}
              ontoggle={(event) => {
                if (board.splitList && event.currentTarget.open) board.locateMemory(card);
              }}
            >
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
                {#if memberships.length}
                  <div class="memberships" role="group" aria-label="Filter by linked themes">
                    <span class="label">Filter by theme</span>
                    {#each memberships as theme (theme.id)}
                      <button type="button" class="tool-button" aria-pressed={filters.settings.themeIds.includes(theme.id)}
                        onclick={(event) => {
                          filters.toggleTheme(theme.id);
                          if (!event.detail && filters.matchIds?.has(card.id) === false) search.focus();
                        }}>{theme.title}</button>
                    {/each}
                  </div>
                {/if}
                <button type="button" class="secondary-button" onclick={() => locate(card)}>
                  Locate on board
                </button>
              </div>
            </details>
          </li>
        {/each}
      </ol>
  {:else}
    <div class="empty-list">
      {#if board.activeCards.length}
        <p>No memories match your search or filters.</p>
        <button type="button" class="secondary-button" onclick={(event) => {
          filters.reset();
          if (!event.detail) search.focus();
        }}>Show all memories</button>
      {:else}
        <p>No memories yet. Use the + button to add one.</p>
      {/if}
    </div>
  {/if}
</section>

<style>
  .catalog {
    container-type: inline-size;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    gap: 1rem;
    box-sizing: border-box;
    height: 100%;
    width: min(100%, 68rem);
    padding: 1.5rem 1.5rem 0;
    margin-inline: auto;
    overflow-wrap: anywhere;
    background: var(--paper);
  }

  header {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 1rem;
  }

  h2 {
    margin: 0;
    font-weight: 600;
    font-size: 1.25rem;
    letter-spacing: -0.02em;
  }

  .memory-list {
    overscroll-behavior: contain;
    overflow-y: auto;
    scrollbar-gutter: stable;
    margin: 0;
    border-block-start: 1px solid var(--hairline);
    padding: 0 0 1rem;
    list-style: none;
  }

  .memory-list > li {
    padding: 0;
  }

  .memory-list > li + li {
    border-top: 1px solid var(--hairline);
  }

  summary {
    padding: 1.1rem 0.35rem;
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
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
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
    font-size: 0.72rem;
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
    font-size: 0.72rem;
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

  .memberships {
    display: grid;
    gap: 0.3rem;
    border-top: 1px solid var(--hairline);
    padding-top: 0.7rem;
  }

  .memberships button {
    justify-content: flex-start;
    text-align: left;
    overflow-wrap: anywhere;
  }

  .memory-body > button {
    justify-self: end;
  }

  .empty-body {
    margin: 0;
    color: var(--muted);
  }

  .empty-list {
    align-self: center;
    text-align: center;
    color: var(--muted);
    overflow: auto;
    max-height: 100%;
  }

  @container (max-width: 40rem) {
    header {
      grid-template-columns: max-content minmax(0, 1fr);
      gap: 0.6rem;
    }

    header label:first-of-type {
      grid-column: 1 / -1;
      grid-row: 2;
    }

    header label:last-of-type {
      justify-self: end;
      max-width: 100%;
    }

    .summary-layout {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.65rem;
    }

    .memory-tags {
      justify-content: flex-start;
    }

    .memory-body {
      padding-inline: 1rem;
    }

    .memory-summary > span {
      line-height: 1.5;
    }
  }

  @media (max-width: 1049px) {
    .memory-list {
      padding-bottom: 6rem;
    }
  }

  @media (max-width: 700px), (max-height: 520px) {
    .catalog {
      padding: 0.75rem 1rem 0;
      gap: 0.65rem;
    }

    h2 {
      font-size: 1.05rem;
    }
  }

  @media (max-height: 520px) {
    h2 {
      display: none;
    }

    header {
      grid-template-columns: minmax(0, 1fr) minmax(0, 38%);
    }

    header label:first-of-type {
      grid-column: auto;
      grid-row: auto;
    }
  }
</style>
