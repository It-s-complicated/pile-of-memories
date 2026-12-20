<script lang="ts">
  let {
    onclick,
  }: {
    onclick: () => void;
  } = $props();
</script>

<button type="button" class="card-button fab" aria-label="New memory" title="New memory" {onclick}>
  <svg
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    aria-hidden="true"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
</button>

<style>
  .fab {
    display: grid;
    flex: none;
    width: 3.5rem;
    height: 3.5rem;
    place-items: center;
    border-radius: 50%;
    padding: 0;
    box-shadow: var(--shadow-slip);
  }
</style>
