<script lang="ts">
  import { getBoardControls } from "#lib/board-controls.svelte.js";

  let { cardId }: { cardId: string } = $props();
  const board = getBoardControls();
  let themes = $derived(board.activeThemes.filter((theme) => theme.cardIds.includes(cardId)));
  let first = $derived(
    themes.find((t) => board.filters.settings.themeIds.includes(t.id)) ?? themes[0],
  );
</script>

{#if first}
  <span class="theme-label" title={themes.map((t) => t.title).join(", ")}>
    <svg
      width="14"
      height="14"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M4 3h12v14l-6-4-6 4Z" />
    </svg>
    <span>{first.title}</span>
    {#if themes.length > 1}<b>+{themes.length - 1}</b>{/if}
  </span>
{/if}

<style>
  .theme-label {
    display: inline-flex;
    align-items: center;
    min-width: 0;
    max-width: 100%;
    margin-left: auto;
    gap: 0.25rem;
    color: var(--ink-strong);
    font: 520 0.78rem/1.3 var(--font-body);
    letter-spacing: normal;
    text-transform: none;
  }

  svg,
  b {
    flex: none;
  }

  .theme-label span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  b {
    white-space: nowrap;
    font-weight: 650;
  }
</style>
