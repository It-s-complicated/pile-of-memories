<script lang="ts">
  import { getBoardControls } from "#lib/board-controls.svelte.js";
  import BoardTools from "./BoardTools.svelte";
  import FilterMenu from "./FilterMenu.svelte";
  import ThemeMenu from "./ThemeMenu.svelte";
  import ViewSwitch from "./ViewSwitch.svelte";

  const board = getBoardControls();
  const filters = board.filters;
  const directions = [-1, 1] as const;
  let current = $state<string>();
  let search: HTMLInputElement;
  let index = $derived(filters.results.findIndex((card) => card.id === current));
  let selection = $derived(filters.labels.join(" · "));

  function choose(event: MouseEvent, themeId?: string) {
    current = undefined;
    if (themeId) filters.toggleTheme(themeId);
    else filters.reset();
    // Keyboard users can step with Enter. Taps should not summon a phone keyboard.
    if (!event.detail) search.focus();
  }

  function step(direction: 1 | -1) {
    const matches = filters.results;
    if (!matches.length || board.listOpen) return;
    const start = index < 0 && direction < 0 ? 0 : index;
    const card = matches[(start + direction + matches.length) % matches.length];
    current = card.id;
    board.locateMemory(card);
  }
</script>

<div class={["navigation", { list: board.listOpen }]}>
  <div class="control-panel identity">
    <div class="name">
      <div>
        <h1>Pile of Memories</h1>
        <p>{board.activeCards.length} {board.activeCards.length === 1 ? "memory" : "memories"}
          {#if !board.browseMode && !board.listOpen} · Arrange mode{/if}
        </p>
      </div>
      <BoardTools />
    </div>
    <ViewSwitch />
  </div>

  <div class="control-panel finder">
    <div class="query">
      <label class="memory-field">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <circle cx="10" cy="10" r="6.5" /><path d="m15 15 6 6" />
        </svg>
        <input id="memory-search" bind:this={search} type="search" aria-label="Search memories" placeholder="Search"
          bind:value={filters.search} enterkeyhint="search"
          oninput={() => (current = undefined)}
          onkeydown={(event) => {
            if (event.key === "Enter" && !event.isComposing && filters.count && !board.listOpen) {
              event.preventDefault();
              step(event.shiftKey ? -1 : 1);
            }
          }}
        />
      </label>
      <FilterMenu />
      <ThemeMenu />
    </div>

    {#if filters.count}
      <div class="results">
        <div class="result-name" role="status" aria-live={filters.search && index < 0 ? "off" : "polite"}>
          <span>
            {#if !board.listOpen && index >= 0}{index + 1} of {filters.results.length}
            {:else}{filters.results.length} {filters.results.length === 1 ? "match" : "matches"}{/if}
          </span>
          {#if !board.listOpen && index >= 0}
            {@const card = filters.results[index]}
            <a href={`?memory=${card.id}`} title={card.title}>{card.title}</a>
          {:else if selection}
            <span title={selection}>{selection}</span>
          {/if}
        </div>
        {#if !board.listOpen && filters.results.length}
          {#if filters.results.length > 1}
            {#each directions as direction (direction)}
              {@const label = direction === 1 ? "Next match" : "Previous match"}
              <button type="button" class="tool-button arrow" aria-label={label} title={label} onclick={() => step(direction)}>
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                  <path d={direction === 1 ? "m7 4 6 6-6 6" : "m13 4-6 6 6 6"} />
                </svg>
              </button>
            {/each}
          {/if}
          <button type="button" class="tool-button compact" aria-label="Fit matching memories" title="Fit matching memories"
            onclick={() => { current = undefined; board.fitResults(); }}>Fit</button>
        {/if}
        <button type="button" class="tool-button compact" aria-label="Clear filters" onclick={(event) => choose(event)}>Clear</button>
      </div>
    {:else if board.activeThemes.length}
      <div class="shortcuts" role="group" aria-label="Quick theme filters">
        {#each board.activeThemes.slice(0, 3) as theme (theme.id)}
          <button type="button" class="tool-button" title={theme.title}
            aria-label={`Filter by ${theme.title}`} onclick={(event) => choose(event, theme.id)}>
            <svg width="14" height="16" viewBox="0 0 16 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <path d="M3 3h10v14l-5-3-5 3Z" />
            </svg>
            <span>{theme.title}</span>
          </button>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .navigation {
    position: absolute;
    top: var(--edge);
    left: var(--edge);
    z-index: 6;
    display: grid;
    grid-template-columns: 14rem minmax(0, 1fr);
    gap: 0.75rem;
    align-items: start;
    width: min(57rem, calc(100% - 5.25rem));
  }

  .navigation.list {
    position: relative;
    inset: auto;
    width: min(100%, 68rem);
    margin-inline: auto;
  }

  .name,
  .query,
  .results,
  .shortcuts {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .identity,
  .finder {
    padding: 0.35rem;
  }

  .name {
    padding-left: 0.4rem;
    justify-content: space-between;
  }

  h1, p {
    margin: 0;
  }

  h1 {
    font-size: 1rem;
    font-weight: 650;
    letter-spacing: -0.02em;
  }

  p {
    margin-top: 0.14rem;
    font: 0.76rem var(--font-label);
    color: var(--muted);
  }

  .query .memory-field {
    position: relative;
    flex: 1;
    align-items: center;
  }

  .memory-field svg {
    position: absolute;
    left: 0.65rem;
    color: var(--muted);
    pointer-events: none;
  }

  .memory-field input {
    padding-left: 2.25rem;
  }

  .shortcuts, .results {
    margin-top: 0.3rem;
    padding-top: 0.25rem;
    border-top: 1px solid var(--hairline);
  }

  .shortcuts button {
    justify-content: flex-start;
    font-size: 0.86rem;
    padding-inline: 0.45rem;
  }

  .shortcuts svg {
    flex-shrink: 0;
  }

  .shortcuts span,
  .result-name > * {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .result-name {
    display: grid;
    gap: 0.15rem;
    flex: 1;
    min-width: 0;
    padding-left: 0.45rem;
    font-size: 0.9rem;
  }

  .result-name > :first-child {
    color: var(--muted);
    font-size: 0.8rem;
    font-variant-numeric: tabular-nums;
  }

  .result-name a {
    color: var(--theme-ink);
    font-weight: 600;
  }

  .arrow {
    padding: 0;
    border-color: var(--hairline);
  }

  @media (max-width: 850px) {
    .navigation {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.4rem;
      width: min(30rem, calc(100% - 5.25rem));
    }

    .identity {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .name {
      display: contents;
    }

    .identity :global(.view-switch) {
      order: 1;
    }

    .identity :global(.board-tools-trigger) {
      order: 2;
    }

    .shortcuts {
      overflow-x: auto;
      overscroll-behavior-x: contain;
      scroll-snap-type: x proximity;
    }

    .shortcuts button {
      flex-shrink: 0;
      max-width: 78%;
      scroll-snap-align: start;
    }

    .shortcuts button:focus-visible {
      outline-offset: -2px;
    }
  }

  @media (max-width: 540px) {
    .navigation {
      gap: 0;
    }

    .identity {
      border-bottom: 0;
      border-radius: 4px 4px 0 0;
      padding-bottom: 0;
    }

    .finder {
      border-top: 0;
      border-radius: 0 0 4px 4px;
    }

    .identity :global(.view-switch svg),
    .query > :global(button > svg),
    .memory-field svg {
      display: none;
    }

    .memory-field input {
      padding-inline: 0.45rem;
    }

    .identity :global(.tool-button),
    .query > :global(button),
    .compact {
      padding-inline: 0.3rem;
      font-size: 0.8rem;
    }

    .results, .query {
      gap: 0.1rem;
    }

    .result-name {
      padding-left: 0.15rem;
    }

    .name h1 {
      font-size: 0.9rem;
    }
  }

  @media (max-width: 430px) {
    .results:has(.arrow) {
      flex-wrap: wrap;
      justify-content: space-between;
    }

    .results:has(.arrow) .result-name {
      flex: 0 0 100%;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: 0.6rem;
      padding-block: 0.2rem;
    }

    .results:has(.arrow) .result-name > :first-child {
      flex: none;
    }
  }

  @media (max-height: 520px) and (min-width: 600px) {
    .navigation {
      grid-template-columns: 12rem minmax(0,1fr);
      gap: 0.5rem;
    }

    .identity {
      display: block;
    }

    .name {
      display: flex;
    }

    .query > :global(button > svg) {
      display: none;
    }
  }
</style>
