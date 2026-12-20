<script lang="ts">
  import { cardKindLabels, type Card } from "#lib/card.js";
  import { parseMarkdown } from "#lib/markdown.js";
  import MemoryMarkdown from "./MemoryMarkdown.svelte";

  let { card }: { card: Card } = $props();
  let open = $state(false);
</script>

<details bind:open>
  <summary>
    <span>{card.title}</span>
    <span class="label">{card.archived ? "Archived" : cardKindLabels[card.kind]}</span>
  </summary>
  {#if open}
    <div class="excerpt">
      <MemoryMarkdown parsed={parseMarkdown(card.body)} />
      <a href={`?memory=${card.id}`}>Open memory</a>
    </div>
  {/if}
</details>

<style>
  details {
    min-width: 0;
    flex: 1;
    border-bottom: 1px solid var(--hairline);
  }
  summary {
    box-sizing: border-box;
    min-height: var(--control-size);
    padding: 0.7rem 0.25rem;
    color: var(--ink-strong);
    cursor: pointer;
    font-weight: 550;
    overflow-wrap: anywhere;
  }
  summary:focus-visible {
    outline-offset: -2px;
  }
  .label {
    margin-left: 0.45rem;
  }
  .excerpt {
    font-size: 0.94rem;
    line-height: 1.55;
    padding: 0.2rem 0.9rem 0.7rem;
    background: var(--sheet);
    overflow-wrap: anywhere;
  }
  .excerpt :global(a) {
    color: var(--theme-ink);
  }
  .excerpt :global(pre) {
    overflow: auto;
  }
</style>
