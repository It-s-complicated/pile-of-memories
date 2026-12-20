<script lang="ts">
  import { getBoardControls } from "#lib/board-controls.svelte.js";
  import { cardKindLabels, cardKindSchema } from "#lib/card.js";
  import { fitKeyboard } from "#lib/dialog.js";
  import { toggled } from "#lib/memory-filters.svelte.js";

  let { trigger = $bindable() }: { trigger?: HTMLButtonElement } = $props();
  const board = getBoardControls();
  const filters = board.filters;
  const id = $props.id();
  let showResults: HTMLButtonElement;
  let open = $state(false);
</script>

<button
  bind:this={trigger}
  type="button"
  class="tool-button"
  popovertarget={id}
  disabled={!board.canOpenMemories ||
    (!board.activeCards.length && !board.activeThemes.length && !filters.count)}
>
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    aria-hidden="true"
  >
    <path d="M3 7h3m6 0h9M3 17h9m6 0h3" />
    <circle cx="9" cy="7" r="3" />
    <circle cx="15" cy="17" r="3" />
  </svg>
  Filters
</button>

<form
  {id}
  class="control-panel choices-panel"
  popover="auto"
  aria-label="Filter memories"
  ontoggle={(event) => (open = event.newState === "open")}
  {@attach open && !board.listOpen ? fitKeyboard : undefined}
  onsubmit={(event) => {
    event.preventDefault();
    event.currentTarget.hidePopover();
  }}
>
  <div class="choices">
    {#if !board.listOpen}
      <label class="memory-field">
        <span>Search memories</span>
        <input
          type="search"
          placeholder="Title, text, tag or topic"
          bind:value={filters.search}
          enterkeyhint="search"
        />
      </label>
    {/if}
    <fieldset>
      <legend>Card type</legend>
      {#each cardKindSchema.options as kind (kind)}
        <label>
          <input
            type="checkbox"
            checked={filters.settings.kinds.includes(kind)}
            onchange={() => filters.update({ kinds: toggled(filters.settings.kinds, kind) })}
          />
          {cardKindLabels[kind]}
        </label>
      {/each}
    </fieldset>
    {#if filters.availableTags.length}
      <fieldset>
        <legend>Tags &amp; topics · match any</legend>
        {#each filters.availableTags as tag (tag)}
          <label>
            <input
              type="checkbox"
              checked={filters.settings.tags.includes(tag)}
              onchange={() => filters.update({ tags: toggled(filters.settings.tags, tag) })}
            />
            {tag}
          </label>
        {/each}
      </fieldset>
    {/if}
    {#if filters.themes.length}
      <fieldset>
        <legend>Selected themes</legend>
        {#each filters.themes as theme (theme.id)}
          <label>
            <input
              type="checkbox"
              checked
              onchange={() => {
                filters.toggleTheme(theme.id);
                showResults.focus();
              }}
            />
            {theme.title}
          </label>
        {/each}
      </fieldset>
    {/if}
  </div>
  <footer>
    <button
      type="button"
      class="tool-button"
      disabled={!filters.count}
      onclick={() => {
        filters.reset();
        showResults.focus();
      }}
    >
      Clear all
    </button>
    <button bind:this={showResults} type="submit" class="card-button">
      Show {filters.results.length}
      {filters.results.length === 1 ? "memory" : "memories"}
    </button>
  </footer>
</form>

<style>
  .choices {
    display: grid;
    gap: 1rem;
    padding: 1rem;
    overflow: auto;
    overscroll-behavior: contain;
  }

  fieldset {
    display: flex;
    flex-wrap: wrap;
    min-width: 0;
    gap: 0.35rem;
    margin: 0;
    border: 0;
    padding: 0;
  }

  legend {
    margin-bottom: 0.5rem;
    padding: 0;
    font-weight: 600;
    font-size: 0.9rem;
  }

  fieldset label {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    min-height: var(--control-size);
    padding-inline: 0.6rem;
    box-sizing: border-box;
    border: 1px solid var(--hairline);
    border-radius: 3px;
    font-size: 0.86rem;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  fieldset label:has(:checked) {
    background: var(--ink-tint);
    border-color: var(--control-border);
    color: var(--ink-strong);
  }

  input[type="checkbox"] {
    flex: none;
    width: 1rem;
    height: 1rem;
    margin: 0;
  }
</style>
