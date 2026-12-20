<script lang="ts">
  import type { Snippet } from "svelte";
  let { label, children }: { label: string; children: Snippet } = $props();

  function reveal(panel: HTMLElement) {
    // Move to the expanded row after the dialog has focused its new heading.
    queueMicrotask(() => {
      panel.focus({ preventScroll: true });
      panel.scrollIntoView({ block: "start" });
    });
  }
</script>

<section tabindex="-1" aria-label={label} {@attach reveal}>
  {@render children()}
</section>

<style>
  section {
    border-left: 3px solid var(--theme-ink);
    margin-block: 0.3rem 0.9rem;
    padding: var(--pad);
    background: var(--sheet);
    scroll-margin-top: 3.5rem;
    outline-offset: -2px;
  }
  @media (max-width: 420px) {
    section {
      padding: 0.75rem;
    }
  }
</style>
