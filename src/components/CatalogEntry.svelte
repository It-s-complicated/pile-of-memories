<script lang="ts">
  import type { LabelKind } from "#lib/labels.js";
  import { getPrimaryTagAccent, getTopicTagColor } from "#lib/scene.js";

  let {
    name,
    kind,
    description,
    count,
    selectFor,
    expanded,
    disabled,
    onclick,
  }: {
    name: string;
    kind?: LabelKind;
    description?: string;
    count: number;
    selectFor?: string;
    expanded: boolean;
    disabled: boolean;
    onclick: () => void;
  } = $props();
  const id = $props.id();
</script>

{#snippet content()}
  <span class="entry">
    {#if kind}
      <span
        class={["tag", { primary: kind === "tag" }]}
        style:--accent={kind === "tag" ? getPrimaryTagAccent(name) : getTopicTagColor(name)}
      >
        {name}
      </span>
    {:else}
      <strong>{name}</strong>
    {/if}
    <span {id} aria-hidden="true" class="metadata">
      <span class="count">{count} {count === 1 ? "memory" : "memories"}</span>
      {#if description}<span class="description">{description}</span>{/if}
    </span>
  </span>
{/snippet}

{#if selectFor}
  <label for={selectFor}>{@render content()}</label>
{:else}
  <button type="button" {disabled} {onclick} aria-expanded={expanded} aria-describedby={id}>
    {@render content()}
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
{/if}

<style>
  button,
  label {
    box-sizing: border-box;
    min-width: 0;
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

  label:hover,
  button:is(:hover, :focus-visible):enabled {
    background: var(--ink-tint);
    outline-offset: -2px;
  }

  button[aria-expanded="true"] {
    background: var(--ink-tint);
    border-color: var(--theme-ink);
  }

  button[aria-expanded="true"] svg {
    rotate: 90deg;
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

  .tag {
    justify-self: start;
    border: 1px solid color-mix(in oklch, var(--accent) 55%, var(--paper));
    border-radius: 2px;
    padding: 0.3rem 0.45rem;
    color: var(--accent);
    font: 0.78rem var(--font-label);
    text-transform: uppercase;
  }

  .primary {
    color: var(--paper);
    background: var(--accent);
    border-color: transparent;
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
