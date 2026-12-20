<script lang="ts">
  let {
    label,
    count,
    onclick,
    disabled,
  }: {
    label: string;
    count: number;
    onclick: () => void;
    disabled: boolean;
  } = $props();
</script>

<button type="button" class="secondary-button" {onclick} disabled={disabled || !count}>
  <span>{label}</span>
  <span class="count">{count}</span>
  <svg
    width="18"
    height="18"
    viewBox="0 0 18 18"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    aria-hidden="true"
  >
    <path d="M2 9h13m-5-5 5 5-5 5" />
  </svg>
</button>

<style>
  button {
    display: flex;
    width: 100%;
    gap: 0.6rem;
    min-height: 3rem;
    text-align: left;
    background: var(--ink-tint);
    padding-block: 0.75rem;
  }

  .count {
    margin-left: auto;
    font: 1.15rem var(--font-label);
    font-variant-numeric: tabular-nums;
  }

  svg {
    flex: none;
  }
</style>
