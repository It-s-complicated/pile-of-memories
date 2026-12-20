<script lang="ts">
  import { getBoardControls } from "#lib/board-controls.svelte.js";
  import BoardTools from "./BoardTools.svelte";
  import FilterMenu from "./FilterMenu.svelte";
  import ThemeMenu from "./ThemeMenu.svelte";
  import ViewSwitch from "./ViewSwitch.svelte";

  const board = getBoardControls();
  const filters = board.filters;
  let filterButton = $state<HTMLButtonElement>();

  function clearFilters() {
    filters.reset();
    filterButton?.focus();
  }
</script>

<div class={["control-panel navigation", { list: board.listOpen }]}>
  <div class="identity">
    <div>
      <h1>Pile of Memories</h1>
      <p role="status" aria-live={filters.search ? "off" : "polite"}>
        {filters.count ? `${filters.results.length} of ${board.activeCards.length}` : board.activeCards.length}
        {board.activeCards.length === 1 ? "memory" : "memories"}
        {#if !board.browseMode && !board.listOpen} · Arrange mode{/if}
      </p>
    </div>
    <BoardTools />
  </div>
  <div class="actions">
    <ViewSwitch />
    <FilterMenu bind:trigger={filterButton} />
    <ThemeMenu />
  </div>
  {#if filters.count}
    <div class="selection">
      <span>{[filters.search.trim(), ...filters.labels].filter(Boolean).join(" · ")}</span>
      {#if !board.listOpen && filters.results.length}
        <button type="button" class="tool-button" aria-label="Fit matching memories" title="Fit matching memories" onclick={board.fitResults}>Fit</button>
      {/if}
      <button type="button" class="tool-button" aria-label="Clear filters" onclick={clearFilters}>Clear</button>
    </div>
  {/if}
</div>

<style>
  .navigation {
    position: absolute;
    top: var(--edge);
    left: var(--edge);
    z-index: 6;
    width: min(23rem, calc(100% - 5.25rem));
  }

  .navigation.list {
    position: relative;
    inset: auto;
    align-self: start;
    width: 100%;
  }

  @media (min-width: 701px) and (max-width: 1020px) {
    .navigation.list {
      width: 23rem;
      margin-left: var(--edge);
    }
  }

  @media (max-width: 700px) {
    .navigation.list {
      border: 0;
      border-bottom: 1px solid var(--hairline);
      border-radius: 0;
      box-shadow: none;
    }
  }

  .identity,
  .actions,
  .selection {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.3rem;
  }

  .identity {
    padding: 0.65rem 0.4rem 0.65rem 1rem;
  }

  h1 {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 650;
    letter-spacing: -0.02em;
  }

  p {
    margin: 0.15rem 0 0;
    font: 0.8rem var(--font-label);
    color: var(--muted);
  }

  .actions, .selection {
    border-top: 1px solid var(--hairline);
  }

  .selection {
    gap: 0.5rem;
    background: var(--ink-tint);
    padding-left: 0.8rem;
  }

  .selection span {
    flex: 1;
    font-size: 0.9rem;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  @media (min-width: 1021px) and (min-height: 700px) {
    .navigation {
      width: 19rem;
    }

    .actions {
      flex-wrap: wrap;
    }

    .actions :global(.view-switch) {
      flex: 1;
      margin-right: 0.25rem;
    }
  }

  @media (max-width: 460px) {
    .actions :global(.view-switch svg),
    .actions > :global(button > svg) {
      display: none;
    }

    .actions :global(.view-switch button),
    .actions > :global(button) {
      min-width: 44px;
      padding-inline: 0.35rem;
      font-size: 0.86rem;
    }
  }

  @media (max-height: 520px) and (min-width: 640px) {
    .navigation.list {
      display: grid;
      grid-template-columns: 1fr max-content;
      width: calc(100% - 2 * var(--edge));
      margin: 0 var(--edge);
    }

    .list .selection {
      grid-column: 1 / -1;
    }

    .list .actions {
      border-top: 0;
      gap: 0.45rem;
    }
  }
</style>
