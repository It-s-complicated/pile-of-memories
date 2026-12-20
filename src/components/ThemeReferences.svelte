<script lang="ts">
  import { getBoardControls } from "#lib/board-controls.svelte.js";

  let { cardId }: { cardId: string } = $props();
  const board = getBoardControls();
  let memberships = $derived(board.activeThemes.filter((theme) => theme.cardIds.includes(cardId)));
  let titles = $derived(memberships.map((t) => t.title).join(", "));
</script>

{#if memberships.length}
  <span class="references" role="img" aria-label={`Living Themes: ${titles}`} title={titles}>
    {#each memberships.slice(0, 3) as theme (theme.id)}
      <span class={["reference", { selected: board.filters.settings.themeIds.includes(theme.id) }]}>
        {String(board.activeThemes.indexOf(theme) + 1).padStart(2, "0")}
      </span>
    {/each}
    {#if memberships.length > 3}+{memberships.length - 3}{/if}
  </span>
{/if}

<style>
  .references {
    display: inline-flex;
    margin-left: auto;
    align-items: center;
    gap: 0.25rem;
    font: 700 0.8rem/1.1 var(--font-label);
    color: var(--ink-strong);
  }

  .reference {
    padding: 0.12rem 0.25rem;
    border-radius: 2px;
    background: var(--ink-tint);
  }

  .reference.selected {
    background: var(--theme-ink);
    color: var(--paper);
  }
</style>
