<script lang="ts">
  import type { Snippet } from "svelte";
  let {
    children,
    preview,
    reading = $bindable(false),
  }: { children: Snippet; preview: Snippet; reading?: boolean } = $props();
</script>

<div class={["pair", { reading }]}>
  <div class="switch" role="group" aria-label="Editor view">
    <button
      type="button"
      class="tool-button"
      aria-pressed={!reading}
      onclick={() => (reading = false)}
    >
      Edit fields
    </button>
    <button
      type="button"
      class="tool-button"
      aria-pressed={reading}
      onclick={() => (reading = true)}
    >
      Preview
    </button>
  </div>
  <div class="fields">{@render children()}</div>
  <section aria-label="Live preview">
    <h3 class="label">Live preview</h3>
    {@render preview()}
  </section>
</div>

<style>
  .pair {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 1.5rem;
    align-items: start;
  }

  .switch {
    display: none;
  }

  section {
    position: sticky;
    top: 0;
    padding: var(--pad);
    border: 1px solid var(--hairline);
    border-radius: 3px;
    background: var(--sheet);
  }

  h3 {
    margin: 0 0 1rem;
    border-bottom: 1px solid var(--control-border);
    padding-bottom: 0.65rem;
  }

  @media (max-width: 700px) {
    .pair {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.9rem;
    }
    .switch {
      display: flex;
      gap: 0.5rem;
      position: sticky;
      top: calc(0px - var(--pad));
      z-index: 1;
      background: var(--paper);
      padding-block: 0.4rem;
      border-bottom: 1px solid var(--hairline);
    }
    .reading .fields,
    .pair:not(.reading) section {
      display: none;
    }
    section {
      position: static;
    }
  }
</style>
