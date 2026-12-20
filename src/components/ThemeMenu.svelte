<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import { getBoardControls } from "#lib/board-controls.svelte.js";

  const board = getBoardControls();
  const filters = board.filters;
  const id = $props.id();
  const wide = new MediaQuery("(min-width: 1021px) and (min-height: 700px)");
  let expanded = $state(true);
  let panel = $state<HTMLDivElement>();

  function readTheme(themeId?: string) {
    panel?.hidePopover();
    board.openThemes(themeId);
  }
</script>

{#snippet entries()}
  <div class="entries">
    {#each board.activeThemes as theme, i (theme.id)}
      <div class="entry">
        <label>
          <input type="checkbox" checked={filters.settings.themeIds.includes(theme.id)}
            onchange={() => filters.toggleTheme(theme.id)} />
          <span class="reference" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
          <span>{theme.title}</span>
          <span class="count">{theme.cardIds.length}</span>
        </label>
        <button type="button" class="tool-button read" aria-label={`Read ${theme.title}`}
          title={`Read ${theme.title}`} onclick={() => readTheme(theme.id)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1V5Zm9 1v14" />
          </svg>
        </button>
      </div>
    {:else}
      <p>{board.themesReady ? "Create a theme or review suggestions in Manage." : "Waiting for themes…"}</p>
    {/each}
  </div>
{/snippet}

{#if wide.current}
  <section class="index" aria-label="Theme index">
    <div class="index-heading">
      <button type="button" class="tool-button" aria-label="Themes" aria-expanded={expanded}
        aria-controls={id} onclick={() => (expanded = !expanded)}>
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d={expanded ? "m4 7 6 6 6-6" : "m7 4 6 6-6 6"} />
        </svg>
        Themes
      </button>
      <button class={board.activeThemes.length ? "tool-button" : "card-button"} type="button" aria-label="Manage themes" disabled={!board.canOpenMemories} onclick={() => readTheme()}>Manage</button>
    </div>
    <div {id} hidden={!expanded}>
      {@render entries()}
    </div>
  </section>
{:else}
  <button type="button" class="tool-button" popovertarget={id} disabled={!board.canOpenMemories}>Themes</button>

  <div {id} bind:this={panel} class="control-panel choices-panel" popover="auto" role="group" aria-label="Filter by theme">
    <div class="theme-choices">
      <h2>Theme index</h2>
      {#if board.activeThemes.length}<p>Match any selected theme</p>{/if}
      {@render entries()}
    </div>
    <footer>
      {#if board.activeThemes.length}
        <button class="tool-button" type="button" onclick={() => readTheme()}>Manage themes</button>
        <button class="card-button" type="button" popovertarget={id} popovertargetaction="hide">
          Show {filters.results.length} {filters.results.length === 1 ? "memory" : "memories"}
        </button>
      {:else}
        <button class="tool-button" type="button" popovertarget={id} popovertargetaction="hide">Close</button>
        <button class="card-button" type="button" onclick={() => readTheme()}>Manage themes</button>
      {/if}
    </footer>
  </div>
{/if}

<style>
  .index {
    width: 100%;
    margin-top: 0.3rem;
    border-top: 1px solid var(--hairline);
  }

  .index-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-block: 0.25rem;
  }

  .index-heading button:first-child {
    font-weight: 650;
  }

  .index .entries {
    max-height: min(42dvh, calc(100dvh - 26rem));
    overflow: auto;
    overscroll-behavior: contain;
  }

  .theme-choices {
    padding: 1rem 1rem 0.5rem;
    overflow: auto;
    overscroll-behavior: contain;
  }

  h2 {
    margin: 0;
    font-size: 1.15rem;
    font-weight: 600;
  }

  p {
    margin: 0.4rem 0.5rem 0.75rem;
    color: var(--muted);
    font-size: 0.88rem;
    line-height: 1.45;
  }

  .theme-choices p {
    margin-inline: 0;
  }

  .entry {
    display: flex;
    align-items: center;
    border-top: 1px solid var(--hairline);
  }

  .entry:has(:checked) {
    color: var(--ink-strong);
    background: var(--ink-tint);
  }

  .entry label {
    display: grid;
    grid-template-columns: 1rem 1.5rem minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.5rem;
    flex: 1;
    min-height: var(--control-size);
    padding: 0.4rem 0.2rem 0.4rem 0.5rem;
    overflow-wrap: anywhere;
    font-size: 0.91rem;
    line-height: 1.35;
    cursor: pointer;
  }

  input {
    width: 1rem;
    height: 1rem;
    margin: 0;
  }

  .reference, .count {
    font: 0.85rem var(--font-label);
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }

  .reference {
    font-weight: 700;
    color: var(--ink-strong);
  }

  .read {
    padding: 0;
  }
</style>
