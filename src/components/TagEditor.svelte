<script lang="ts">
  import type { RemoteFormFields } from "$app/server";
  import { canonicalizeLabels, type LabelKind } from "#lib/labels.js";
  import { getPrimaryTagAccent, getTopicTagColor } from "#lib/scene.js";

  interface Props {
    id: string;
    label?: string;
    kind?: LabelKind;
    value?: string[];
    suggestions?: string[];
    field?: RemoteFormFields<string[]>;
    ready?: boolean;
  }

  let {
    id,
    label = "Tags",
    kind = "tag",
    value = $bindable([]),
    suggestions = [],
    field,
    ready = true,
  }: Props = $props();
  let input = $state("");
  let availableSuggestions = $derived(
    canonicalizeLabels(suggestions).filter(
      (suggestion) => !value.some((label) => label.toLowerCase() === suggestion.toLowerCase()),
    ),
  );

  let unavailableLabels = $derived(
    ready
      ? value.filter(
          (selected) =>
            !suggestions.some((suggestion) => suggestion.toLowerCase() === selected.toLowerCase()),
        )
      : [],
  );

  function addLabel(): void {
    if (!availableSuggestions.includes(input)) return;
    value = canonicalizeLabels([...value, input]);
    input = "";
  }
</script>

<div class="tag-editor">
  <label for={id}>{label}</label>
  {#if value.length}
    <ul aria-label={`Selected ${label.toLowerCase()}`}>
      {#each value as tag, index (tag.toLowerCase())}
        {@const primary = kind === "tag"}
        <li
          class:primary
          style:--tag-color={primary ? getPrimaryTagAccent(tag) : getTopicTagColor(tag)}
        >
          {#if field}<input {...field[index].as("hidden", tag)} />{/if}
          <span>{tag}</span>
          <button
            type="button"
            aria-label={`Remove ${tag}`}
            onclick={() => (value = value.filter((v) => v !== tag))}
          >
            ×
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if unavailableLabels.length}
    <p role="status">
      No longer available as {kind === "tag" ? "tags" : "topics"}: {unavailableLabels.join(", ")}.
      Remove these selections and choose current labels below.
    </p>
  {/if}
  <div class="tag-input">
    <select {id} bind:value={input} disabled={availableSuggestions.length === 0}>
      <option value="">Choose a {kind}…</option>
      {#each availableSuggestions as suggestion (suggestion.toLowerCase())}
        <option value={suggestion}>{suggestion}</option>
      {/each}
    </select>
    <button type="button" onclick={addLabel} disabled={!availableSuggestions.includes(input)}>
      Add
    </button>
  </div>
</div>

<style>
  .tag-editor {
    display: grid;
    gap: 0.4rem;
  }

  label {
    font-family: var(--font-label);
    font-size: 0.68rem;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--muted);
  }

  ul {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    border: 1px solid color-mix(in oklch, var(--tag-color) 55%, var(--paper));
    border-radius: 2px;
    padding: 0.15rem 0.3rem 0.15rem 0.45rem;
    font-family: var(--font-label);
    font-size: 0.68rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--tag-color);
    background: var(--paper);
  }

  li > span {
    text-box: trim-both cap alphabetic;
  }

  li.primary {
    border-color: transparent;
    color: var(--paper);
    background: var(--tag-color);
  }

  li button {
    display: grid;
    width: 1.2rem;
    height: 1.2rem;
    place-items: center;
    border: 0;
    border-radius: 2px;
    color: inherit;
    background: transparent;
    cursor: pointer;
  }

  li button:hover {
    background: color-mix(in oklch, var(--tag-color) 18%, transparent);
  }

  .tag-input {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0.4rem;
  }

  select,
  .tag-input button {
    border: 1px solid var(--hairline);
    border-radius: 3px;
    padding: 0.65rem;
    color: var(--text);
    background: #fff;
  }

  select:focus-visible {
    outline: 2px solid color-mix(in oklch, var(--theme-ink) 55%, var(--paper));
    outline-offset: 1px;
  }

  .tag-input button {
    color: var(--theme-ink);
    cursor: pointer;
  }

  .tag-input button:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  select {
    min-width: 0;
  }

  .tag-input button:hover:not(:disabled) {
    background: var(--ink-tint);
  }
</style>
