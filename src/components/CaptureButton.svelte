<script lang="ts">
  let { onclick }: {
    onclick: () => void;
  } = $props();
</script>

<div class="capture-cluster">
  <button
    type="button"
    class="card-button fab"
    aria-label="New memory"
    title="New memory"
    {onclick}
  >
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  </button>
</div>

<style>
  .capture-cluster {
    position: absolute;
    z-index: 6;
    right: max(1.25rem, env(safe-area-inset-right));
    bottom: max(1.25rem, env(safe-area-inset-bottom));
  }

  .fab {
    display: grid;
    width: 3.5rem;
    height: 3.5rem;
    place-items: center;
    border-radius: 50%;
    padding: 0;
    box-shadow: var(--shadow-slip);
  }
</style>
