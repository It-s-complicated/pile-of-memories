<script lang="ts">
  import type { Card } from "#lib/card.js";
  import { showModal } from "#lib/dialog.js";
  import { getErrorMessage } from "#lib/errors.js";
  import { parseMarkdown } from "#lib/markdown.js";
  import {
    validProposalSources,
    type Theme,
    type ThemeDraft,
    type ThemeAction,
  } from "#lib/themes.js";
  import { editTheme, reviewThemes } from "#lib/themes.remote.js";
  import MemoryMarkdown from "./MemoryMarkdown.svelte";

  let {
    cards,
    themes,
    ready,
    loadError,
    selectedId = $bindable(),
    onclose,
    onhighlight,
  }: {
    cards: Card[];
    themes: Theme[];
    ready: boolean;
    loadError: boolean;
    selectedId: string | undefined;
    onclose: () => void;
    onhighlight: (theme: Theme) => void;
  } = $props();
  let selected = $derived(themes.find((t) => t.id === selectedId));
  let byId = $derived(new Map(cards.map((c) => [c.id, c])));
  let draft = $state<ThemeDraft>();
  let original = $state.raw<Theme>();
  let search = $state("");
  let matches = $derived(
    cards.filter((c) => c.title.toLowerCase().includes(search.trim().toLowerCase())),
  );
  let message = $state("");
  let failure = $state("");
  let busy = $derived(!!editTheme.pending || !!reviewThemes.pending);
  let dialog: HTMLDialogElement;

  function select(id?: string) {
    draft = undefined;
    selectedId = id;
    failure = message = "";
    dialog.scrollTop = 0;
  }
  function edit(theme?: Theme) {
    original = theme;
    const source = theme?.pending ?? theme;
    draft = source
      ? {
          title: source.title,
          body: source.body,
          cardIds: source.cardIds.filter((id) => byId.has(id)),
        }
      : { title: "", body: "", cardIds: [] };
    failure = message = search = "";
    dialog.scrollTop = 0;
  }
  function toggleCard(id: string) {
    if (!draft) return;
    draft.cardIds = draft.cardIds.includes(id)
      ? draft.cardIds.filter((value) => value !== id)
      : [...draft.cardIds, id];
  }
  function cite(card: Card) {
    if (!draft) return;
    if (!draft.cardIds.includes(card.id)) draft.cardIds.push(card.id);
    const title = card.title.replace(/[\\[\]]/g, "\\$&").replace(/\r?\n/g, " ");
    draft.body += `${draft.body ? " " : ""}[${title}](?memory=${card.id})`;
  }
  async function save(input: ThemeAction) {
    failure = "";
    try {
      const id = await editTheme(input);
      select(input.action === "delete" ? undefined : id);
    } catch (e) {
      failure = getErrorMessage(e);
    }
  }
  async function review() {
    failure = message = "";
    try {
      const count = await reviewThemes();
      message = count
        ? `${count} ${count === 1 ? "proposal" : "proposals"} ready for review.`
        : "No new changes to suggest.";
    } catch (e) {
      failure = getErrorMessage(e);
    }
  }
</script>

{#snippet members(ids: string[], label: string)}
  <h4 class="label">{label} · {ids.length}</h4>
  {#each ids as id (id)}
    <a href={`?memory=${id}`}>{byId.get(id)?.title ?? "Memory unavailable"}</a>
  {/each}
{/snippet}

{#snippet reading(version: ThemeDraft, label: string)}
  <article>
    <header>
      <p>{label}</p>
      <h2>{version.title}</h2>
    </header>
    <div class="body"><MemoryMarkdown parsed={parseMarkdown(version.body)} /></div>
    {@render members(version.cardIds, "Linked memories")}
  </article>
{/snippet}

<dialog
  bind:this={dialog}
  class={["memory-dialog themes", { wide: !!selected?.pending && !draft }]}
  aria-label="Living Themes"
  {onclose}
  {@attach showModal}
>
  <form
    method="dialog"
    onsubmit={(e) => {
      e.preventDefault();
      if (draft && !busy && draft.title.trim())
        void save(
          original
            ? { action: "save", id: original.id, updatedAt: original.updatedAt, draft }
            : { action: "create", draft },
        );
    }}
  >
    {#if draft}
      <header>
        <p>Living Themes</p>
        <h2>{original ? "Edit theme" : "New theme"}</h2>
      </header>
      <label class="memory-field">
        <span>Title</span><input required bind:value={draft.title} />
      </label>
      <label class="memory-field">
        <span>Synthesis · Markdown</span><textarea rows="7" bind:value={draft.body}></textarea>
      </label>
      <fieldset>
        <legend>Linked memories · {draft.cardIds.length}</legend>
        <label class="memory-field">
          <input
            type="search"
            aria-label="Find memories"
            placeholder="Find by title"
            bind:value={search}
          />
        </label>
        <div class="choices">
          {#each matches as card (card.id)}
            <div class="row">
              <label>
                <input
                  type="checkbox"
                  checked={draft.cardIds.includes(card.id)}
                  onchange={() => toggleCard(card.id)}
                />
                {card.title}
              </label>
              <button
                type="button"
                class="secondary-button"
                aria-label={`Cite ${card.title}`}
                onclick={() => cite(card)}
              >
                Cite
              </button>
            </div>
          {:else}
            <p>No matching memories.</p>
          {/each}
        </div>
      </fieldset>
      <footer>
        {@render notice()}
        <button
          type="button"
          class="secondary-button"
          disabled={busy}
          onclick={() => select(original?.id)}
        >
          Cancel
        </button>
        <button type="submit" class="card-button" disabled={busy || !draft.title.trim()}>
          {original?.pending || original?.status === "proposed" ? "Accept & save" : "Save theme"}
        </button>
      </footer>
    {:else if selected}
      {@const theme = selected}
      {@const suggestion = theme.pending ?? (theme.status === "proposed" ? theme : null)}
      {@const stale = suggestion && !validProposalSources(suggestion, byId)}
      {@const target = { id: theme.id, updatedAt: theme.updatedAt }}
      <div class="row">
        <button type="button" class="tool-button" onclick={() => select()}>All themes</button>
        {#if theme.status === "active" && theme.cardIds.length}
          <button
            type="button"
            class="secondary-button"
            aria-label="Show only this theme on board"
            title="Replace filters and show this theme on the board"
            onclick={() => onhighlight(theme)}
          >
            Show on board
          </button>
        {/if}
      </div>
      {#if theme.pending}
        {@const proposed = theme.pending}
        <div class="comparison">
          {@render reading(theme, "Current")}
          {@render reading(
            proposed,
            "Proposed · " + new Date(proposed.proposedAt).toLocaleDateString("de-DE"),
          )}
        </div>
        <div class="comparison">
          <div>
            {@render members(
              theme.cardIds.filter((id) => !proposed.cardIds.includes(id)),
              "Removed",
            )}
          </div>
          <div>
            {@render members(
              proposed.cardIds.filter((id) => !theme.cardIds.includes(id)),
              "Added",
            )}
          </div>
        </div>
      {:else}
        {@render reading(
          theme,
          theme.status === "proposed"
            ? "New proposal"
            : theme.status === "hidden"
              ? "Hidden theme"
              : "Living Themes",
        )}
      {/if}
      <div class="row">
        <button
          type="button"
          class="danger-button"
          disabled={busy}
          onclick={() => {
            if (confirm("Delete this theme? Its memories will stay on the board."))
              void save({ ...target, action: "delete" });
          }}
        >
          Delete
        </button>
        <button
          type="button"
          class="secondary-button"
          disabled={busy}
          onclick={() =>
            void save({ ...target, action: theme.status === "hidden" ? "unhide" : "hide" })}
        >
          {theme.status === "hidden" ? "Unhide" : "Hide"}
        </button>
      </div>
      <footer>
        {@render notice()}
        {#if stale}<span role="alert">
            A proposed source is no longer linked or available. Edit the proposal to update its
            citations and memories before saving.
          </span>{/if}
        {#if theme.pending}
          <button
            type="button"
            class="secondary-button"
            disabled={busy}
            onclick={() => void save({ ...target, action: "keep" })}
          >
            Keep current
          </button>
          <button
            type="button"
            class="secondary-button"
            disabled={busy || !!stale}
            onclick={() => void save({ ...target, action: "split" })}
          >
            Keep both
          </button>
        {/if}
        <button type="button" class="secondary-button" disabled={busy} onclick={() => edit(theme)}>
          {theme.pending ? "Edit & save" : "Edit"}
        </button>
        {#if theme.pending || theme.status === "proposed"}
          <button
            type="button"
            class="card-button"
            disabled={busy || !!stale}
            onclick={() => void save({ ...target, action: "accept" })}
          >
            Accept
          </button>
        {:else}
          <button type="button" class="card-button" onclick={onclose}>Done</button>
        {/if}
      </footer>
    {:else}
      <header>
        <p>Memory board</p>
        <h2>Living Themes</h2>
      </header>
      {#if loadError}<p role="alert">Could not load themes. Reconnect on the board.</p>
      {:else if !ready}<p>Loading themes…</p>
      {:else}
        {#if !themes.length}<p>
            Connect memories with a short essay. Create a theme yourself or review suggestions from
            the whole pile.
          </p>{/if}
        {#each ["proposed", "active", "hidden"] as status (status)}
          {@const group = themes.filter((t) => t.status === status)}
          {#if group.length}
            <section>
              <h3 class="label">
                {status === "proposed" ? "New proposals" : status} · {group.length}
              </h3>
              {#each group as theme (theme.id)}
                <button class="row entry" type="button" onclick={() => select(theme.id)}>
                  <strong>{theme.title}</strong>
                  <span>
                    {theme.pending ? "Update · " : ""}{theme.cardIds.length}
                    {theme.cardIds.length === 1 ? "memory" : "memories"}
                  </span>
                </button>
              {/each}
            </section>
          {/if}
        {/each}
        <small>
          Review sends active memories, themes and link decisions to OpenCode. You decide what to
          apply.
        </small>
      {/if}
      <footer>
        {@render notice()}
        <button type="button" class="secondary-button" onclick={onclose}>Done</button>
        <button
          type="button"
          class="secondary-button"
          disabled={busy || !ready || !cards.length}
          onclick={() => void review()}
        >
          {reviewThemes.pending ? "Reviewing…" : "Review themes"}
        </button>
        <button type="button" class="card-button" disabled={busy} onclick={() => edit()}>
          New theme
        </button>
      </footer>
    {/if}
  </form>
</dialog>

{#snippet notice()}
  {#if failure}<span role="alert">{failure}</span>{:else if message}<span role="status">
      {message}
    </span>{/if}
{/snippet}

<style>
  .themes {
    width: min(42rem, calc(100vw - 2rem));
    overflow-wrap: anywhere;
  }
  .themes.wide {
    width: min(64rem, calc(100vw - 2rem));
  }
  .themes form {
    grid-template-columns: minmax(0, 1fr);
  }
  .comparison {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1.5rem;
  }
  .comparison > :last-child {
    border-left: 1px solid var(--hairline);
    padding-left: 1.5rem;
  }
  .choices {
    max-height: 30dvh;
    overflow: auto;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding-block: 0.35rem;
  }
  .row label {
    flex: 1;
    cursor: pointer;
  }
  .entry {
    width: 100%;
    text-align: left;
    min-height: 44px;
    background: transparent;
    border: 0;
    border-top: 1px solid var(--hairline);
    cursor: pointer;
    color: inherit;
  }
  .entry:hover {
    background: var(--ink-tint);
  }
  .entry span,
  small {
    font-size: 0.84rem;
    color: var(--muted);
  }
  .entry span {
    flex-shrink: 0;
  }
  .body {
    line-height: 1.6;
  }
  .body :global(a) {
    color: var(--theme-ink);
  }
  .body :global(pre) {
    overflow: auto;
  }
  a {
    display: block;
    color: var(--theme-ink);
    padding-block: 0.25rem;
  }
  .label {
    margin: 0.65rem 0;
  }
  footer span {
    width: 100%;
  }
  [role="alert"] {
    color: var(--danger);
  }
  @media (max-width: 640px) {
    .comparison {
      grid-template-columns: 1fr;
    }
    .comparison > :last-child {
      border-left: 0;
      border-top: 1px solid var(--hairline);
      padding: 1rem 0 0;
    }
  }
</style>
