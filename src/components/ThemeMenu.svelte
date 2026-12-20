<script lang="ts">
  import { getBoardControls } from "#lib/board-controls.svelte.js";

  const board = getBoardControls();
  const filters = board.filters;
  const id = $props.id();
  let panel: HTMLDivElement;

  function readTheme(themeId?: string) {
    panel.hidePopover();
    board.openThemes(themeId);
  }
</script>

<button type="button" class="tool-button" popovertarget={id} disabled={!board.canOpenMemories}>
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    aria-hidden="true"
  >
    <path d="M4 5c3-1 6-1 8 1 2-2 5-2 8-1v14c-3-1-6-1-8 1-2-2-5-2-8-1V5Zm8 1v14" />
  </svg>
  Themes
</button>

<div
  {id}
  bind:this={panel}
  class="control-panel choices-panel"
  popover="auto"
  role="group"
  aria-label="Filter by theme"
>
  <div class="theme-choices">
    <h2>Living Themes</h2>
    {#if board.activeThemes.length}
      <p>Match any selected theme</p>
    {/if}
    {#each board.activeThemes as theme (theme.id)}
      <div class="theme-entry">
        <label>
          <input
            type="checkbox"
            checked={filters.settings.themeIds.includes(theme.id)}
            onchange={() => filters.toggleTheme(theme.id)}
          />
          <span>{theme.title}</span>
          <span class="count">{theme.cardIds.length}</span>
        </label>
        <button
          type="button"
          class="tool-button"
          aria-label={`Read ${theme.title}`}
          onclick={() => readTheme(theme.id)}
        >
          Read
        </button>
      </div>
    {:else}
      <p>
        {board.themesReady
          ? "No active themes yet. Create one or review suggestions in Living Themes."
          : "Waiting for themes…"}
      </p>
    {/each}
  </div>
  <footer>
    {#if board.activeThemes.length}
      <button class="tool-button" type="button" onclick={() => readTheme()}>Manage themes</button>
      <button class="card-button" type="button" popovertarget={id} popovertargetaction="hide">
        Show {filters.results.length}
        {filters.results.length === 1 ? "memory" : "memories"}
      </button>
    {:else}
      <button class="tool-button" type="button" popovertarget={id} popovertargetaction="hide">
        Close
      </button>
      <button class="card-button" type="button" onclick={() => readTheme()}>Manage themes</button>
    {/if}
  </footer>
</div>

<style>
  .theme-choices {
    padding: 1rem 1rem 0.5rem;
    overflow: auto;
    overscroll-behavior: contain;
  }

  h2 {
    margin: 0;
    font-weight: 600;
    font-size: 1.25rem;
  }

  p {
    margin: 0.4rem 0 0.75rem;
    color: var(--muted);
    font-size: 0.9rem;
    line-height: 1.45;
  }

  .theme-entry,
  .theme-entry label {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }

  .theme-entry {
    border-top: 1px solid var(--hairline);
  }

  .theme-entry label {
    flex: 1;
    min-height: var(--control-size);
    padding-block: 0.35rem;
    overflow-wrap: anywhere;
    font-weight: 500;
    line-height: 1.35;
    cursor: pointer;
  }

  .theme-entry input {
    flex: none;
    width: 1.1rem;
    height: 1.1rem;
    margin: 0;
  }

  .count {
    margin-left: auto;
    font-family: var(--font-label);
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
</style>
