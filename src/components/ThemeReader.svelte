<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import { getBoardControls } from "#lib/board-controls.svelte.js";
  import { parseMarkdown } from "#lib/markdown.js";
  import MemoryMarkdown from "./MemoryMarkdown.svelte";

  const board = getBoardControls();
  const compact = new MediaQuery("max-height: 700px");
  let expanded = $derived(!compact.current);
  let theme = $derived(board.featuredTheme);
  let selected = $derived(!!theme && board.filters.settings.themeIds.includes(theme.id));
</script>

{#if theme}
  {@const entry = theme}
  <section class="control-panel reader" aria-label="Theme preview">
    <div class="pager">
      <button type="button" class="tool-button disclosure" title={expanded ? "Collapse preview" : "Expand preview"}
        aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
        <svg width="16" height="18" viewBox="0 0 16 20" fill="currentColor" aria-hidden="true">
          <path d="M2 1h12v18l-6-4-6 4Z" />
        </svg>
        <span>{expanded ? "Theme preview" : entry.title}</span>
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d={expanded ? "m4 7 6 6 6-6" : "m4 13 6-6 6 6"} />
        </svg>
      </button>
      {#if board.activeThemes.length > 1}
        <span class="position">{board.featuredIndex + 1} / {board.activeThemes.length}</span>
        <button type="button" class="tool-button arrow" aria-label="Previous theme"
          onclick={() => board.changeFeaturedTheme(-1)}>
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m13 4-6 6 6 6" /></svg>
        </button>
        <button type="button" class="tool-button arrow" aria-label="Next theme"
          onclick={() => board.changeFeaturedTheme(1)}>
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m7 4 6 6-6 6" /></svg>
        </button>
      {/if}
    </div>

    {#if expanded}
      <h2 aria-live="polite">{entry.title}</h2>
      {#if entry.body.trim()}
        <div class="excerpt" inert>
          <MemoryMarkdown parsed={parseMarkdown(entry.body)} />
        </div>
      {/if}
      <footer>
        <button class="tool-button" type="button" title={`Filter by ${entry.title}`}
          aria-pressed={selected} onclick={() => board.filters.toggleTheme(entry.id)}>
          {selected ? "In filters" : "Filter"} · {entry.cardIds.length} {entry.cardIds.length === 1 ? "memory" : "memories"}
        </button>
        <button type="button" class="secondary-button" onclick={() => board.openThemes(entry.id)}>Read theme</button>
      </footer>
    {/if}
  </section>
{/if}

<style>
  .reader {
    position: absolute;
    z-index: 5;
    width: min(27rem, calc(100% - 23rem));
    right: 6rem;
    bottom: max(2rem, env(safe-area-inset-bottom));
    padding: 0.4rem;
    max-height: calc(100dvh - 12rem);
    overflow: auto;
    overscroll-behavior: contain;
  }

  .pager, footer {
    display: flex;
    align-items: center;
    gap: 0.35rem;
  }

  .disclosure {
    flex: 1;
    justify-content: flex-start;
    min-width: 0;
  }

  .disclosure[aria-expanded] {
    border-color: transparent;
    background: transparent;
  }

  .disclosure:hover {
    background: var(--ink-tint);
  }

  .disclosure span {
    display: -webkit-box;
    line-clamp: 2;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    text-align: left;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  svg {
    flex: none;
  }

  .position {
    font: 0.85rem var(--font-label);
    color: var(--muted);
  }

  .arrow {
    border-color: var(--hairline);
    padding: 0;
  }

  h2 {
    margin: 0.45rem 0.6rem;
    font-weight: 620;
    font-size: 1.25rem;
    letter-spacing: -0.02em;
    line-height: 1.2;
    overflow-wrap: anywhere;
    text-wrap: balance;
  }

  .excerpt {
    display: -webkit-box;
    line-clamp: 3;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    max-height: 4.5em;
    margin: 0.5rem 0.6rem 0.8rem;
    font-size: 0.94rem;
    line-height: 1.5;
    color: var(--muted);
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .excerpt :global(*) {
    margin: 0;
    font-size: inherit;
    color: inherit;
    text-decoration: none;
  }

  footer {
    justify-content: space-between;
    padding: 0.6rem 0.2rem 0.2rem;
    border-top: 1px solid var(--hairline);
  }

  @media (max-width: 735px) {
    .reader {
      width: min(25rem, calc(100% - 2rem));
      right: 1rem;
      bottom: max(8.5rem, calc(env(safe-area-inset-bottom) + 7.5rem));
      max-height: clamp(4rem, calc(100dvh - 20rem), 38dvh);
    }

    h2 {
      font-size: 1.06rem;
    }

    .excerpt {
      display: none;
    }

    footer button, .disclosure {
      padding-inline: 0.5rem;
      font-size: 0.85rem;
    }
  }

  @media (max-height: 520px) and (max-width: 519px) {
    .reader {
      display: none;
    }
  }

  @media (max-height: 540px) and (min-width: 520px) {
    .reader {
      width: calc(100% - 17rem);
      right: 6.25rem;
      bottom: 1.25rem;
      max-height: calc(100dvh - 10rem);
    }

    .excerpt {
      display: none;
    }
  }
</style>
