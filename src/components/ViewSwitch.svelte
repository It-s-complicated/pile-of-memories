<script lang="ts">
  import { getBoardControls } from "#lib/board-controls.svelte.js";

  const board = getBoardControls();
  let listButton: HTMLButtonElement;

  // A narrower window can hide the focused card while the catalog stays open.
  $effect.pre(() => {
    if (board.listOpen && !board.splitList && document.activeElement?.closest(".board-surface")) {
      listButton.focus();
    }
  });
</script>

<div class="view-switch" role="group" aria-label="View">
  <button type="button" class="tool-button" aria-pressed={!board.listOpen} onclick={board.closeList}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
      <rect x="3" y="4" width="11" height="8" rx="1" />
      <rect x="10" y="15" width="11" height="6" rx="1" />
      <path d="M17 5h4v6M7 18H3v-3" />
    </svg>
    Board
  </button>
  <button bind:this={listButton} type="button" class="tool-button" aria-pressed={board.listOpen} onclick={board.openList} disabled={!board.canOpenMemories}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
      <path d="M3 5h3m3 0h12M3 12h3m3 0h12M3 19h3m3 0h12" />
    </svg>
    List
  </button>
</div>

<style>
  .view-switch {
    display: flex;
    gap: 0.125rem;
  }

  .view-switch button {
    flex: auto;
  }
</style>
