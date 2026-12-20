<script lang="ts">
  import { getBoardControls } from "#lib/board-controls.svelte.js";
  import BoardTools from "./BoardTools.svelte";
  import CaptureButton from "./CaptureButton.svelte";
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

<div class={["control-panel plate", { list: board.listOpen }]}>
  <div class="identity">
    <div>
      <h1>Pile of Memories</h1>
      <p role="status" aria-live={filters.search ? "off" : "polite"}>
        {filters.count
          ? `${filters.results.length} of ${board.activeCards.length}`
          : board.activeCards.length}
        {board.activeCards.length === 1 ? "memory" : "memories"}
        {#if !board.browseMode && !board.listOpen}
          · Arrange mode{/if}
      </p>
    </div>
    <BoardTools />
  </div>
  {#if filters.count}
    <div class="selection">
      <span>{[filters.search.trim(), ...filters.labels].filter(Boolean).join(" · ")}</span>
      {#if !board.listOpen && filters.results.length}
        <button
          type="button"
          class="tool-button"
          aria-label="Fit matching memories"
          title="Fit matching memories"
          onclick={board.fitResults}
        >
          Fit
        </button>
      {/if}
      <button type="button" class="tool-button" aria-label="Clear filters" onclick={clearFilters}>
        Clear
      </button>
    </div>
  {/if}
</div>

<div class="dock" role="group" aria-label="Browse and capture">
  <div class="control-panel actions">
    <ViewSwitch />
    <FilterMenu bind:trigger={filterButton} />
    <ThemeMenu />
  </div>
  <CaptureButton onclick={board.openCapture} />
</div>

<style>
  .plate {
    position: absolute;
    top: var(--edge);
    left: var(--edge);
    z-index: 6;
    width: min(17rem, calc(100% - 5.25rem));
  }

  .plate.list {
    position: relative;
    inset: auto;
    margin-inline: auto;
    width: min(100%, 68rem);
    padding: 0.75rem 1.5rem 0;
    border: 0;
    box-shadow: none;
  }

  .identity,
  .selection {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.4rem 0.4rem 0.4rem 0.9rem;
  }

  .list .identity {
    padding: 0;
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

  .selection {
    gap: 0.4rem;
    padding-block: 0.15rem;
    border-top: 1px solid var(--hairline);
    background: var(--ink-tint);
  }

  .list .selection {
    margin-top: 0.5rem;
  }

  .selection span {
    flex: 1;
    font-size: 0.9rem;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .dock {
    position: absolute;
    z-index: 6;
    bottom: var(--dock-inset);
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .actions {
    display: flex;
    align-items: stretch;
    gap: 0.3rem;
    padding: 0.4rem;
  }

  .actions > :global(button),
  .actions :global(.view-switch button) {
    min-height: 44px;
    padding-inline: 1rem;
  }

  @media (min-width: 701px) {
    .actions :global(.view-switch button) {
      flex: auto;
    }
  }

  @media (max-width: 700px) {
    .plate.list {
      padding: 0.6rem 1rem 0;
    }

    .dock {
      width: min(26rem, calc(100% - 1.5rem));
      gap: 0.5rem;
    }

    .actions {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      padding: 0.25rem;
      gap: 0.125rem;
    }

    .actions :global(.view-switch) {
      grid-column: span 2;
    }

    .actions > :global(button),
    .actions :global(.view-switch button) {
      flex-direction: column;
      gap: 0.25rem;
      padding: 0.45rem 0;
      font-size: 0.78rem;
    }

    .actions > :global(button svg),
    .actions :global(.view-switch svg) {
      width: 20px;
      height: 20px;
    }
  }

  @media (max-height: 520px) {
    .plate.list {
      display: flex;
      align-items: center;
      gap: 1rem;
      padding: 0.5rem 1rem 0;
    }

    .list .identity {
      gap: 0.5rem;
    }

    .list .selection {
      flex: 1;
      min-width: 0;
      margin-top: 0;
      border-top: 0;
    }
  }
</style>
