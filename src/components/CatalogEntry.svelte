<script lang="ts">
  import type { LabelKind } from "#lib/labels.js";
  import LabelBadge from "./LabelBadge.svelte";

  let {
    name,
    kind,
    description,
    count,
    disabled,
    onclick,
  }: {
    name: string;
    kind?: LabelKind;
    description?: string;
    count: number;
    disabled: boolean;
    onclick: () => void;
  } = $props();
  const id = $props.id();
</script>

<button type="button" {disabled} {onclick} aria-describedby={id}>
  <span class="entry">
    {#if kind}
      <LabelBadge {kind} {name} />
    {:else}
      <strong>{name}</strong>
    {/if}
    <span {id} aria-hidden="true" class="metadata">
      <span class="count">{count} {count === 1 ? "memory" : "memories"}</span>
      {#if description}<span class="description">{description}</span>{/if}
    </span>
  </span>
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    aria-hidden="true"
  >
    <path d="m6 3 5 5-5 5" />
  </svg>
</button>

<style>
  button {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    width: 100%;
    min-height: var(--control-size);
    border: 0;
    border-top: 1px solid var(--hairline);
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    padding: 0.8rem 0.3rem;
  }

  button:is(:hover, :focus-visible):enabled {
    background: var(--ink-tint);
    outline-offset: -2px;
  }

  button:disabled {
    cursor: default;
  }

  svg {
    flex: none;
    color: var(--theme-ink);
  }

  .entry {
    flex: 1;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.35rem 0.6rem;
    align-items: center;
    overflow-wrap: anywhere;
  }

  strong {
    font-weight: 600;
  }

  .metadata {
    display: contents;
    color: var(--muted);
  }

  .count {
    font: 0.8rem var(--font-label);
  }

  .description {
    grid-column: 1 / -1;
    display: -webkit-box;
    line-clamp: 2;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    font-size: 0.86rem;
  }
</style>
