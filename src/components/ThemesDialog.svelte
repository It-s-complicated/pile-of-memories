<script lang="ts">
  import type { Card } from "#lib/card.js";
  import { toggled } from "#lib/memory-filters.svelte.js";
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
  import LivePreview from "./LivePreview.svelte";
  import ManagerDialog from "./ManagerDialog.svelte";
  import CatalogEntry from "./CatalogEntry.svelte";
  import DeleteAction from "./DeleteAction.svelte";

  let {
    cards,
    cardsReady,
    themes,
    ready,
    loadError,
    selectedId = $bindable(),
    onclose,
    onhighlight,
  }: {
    cards: Card[];
    cardsReady: boolean;
    themes: Theme[];
    ready: boolean;
    loadError: boolean;
    selectedId: string | undefined;
    onclose: () => void;
    onhighlight: (theme: Theme) => void;
  } = $props();

  type EditMode = {
    kind: "edit";
    original?: Theme;
    draft: ThemeDraft;
    search: string;
    linkedOnly: boolean;
    previewing: boolean;
  };
  type Mode = { kind: "browse" } | { kind: "request-review" } | EditMode;
  type Notice = { kind: "status" | "error"; text: string };

  const formId = $props.id();
  let selected = $derived(themes.find((t) => t.id === selectedId));
  let byId = $derived(new Map(cards.map((c) => [c.id, c])));
  let mode = $state<Mode>({ kind: "browse" });
  let notice = $state<Notice | null>(null);
  let query = $state("");
  let term = $derived(query.trim().toLowerCase());
  let results = $derived(
    themes.filter((theme) =>
      [theme.title, theme.body, theme.pending?.title, theme.pending?.body].some((text) =>
        text?.toLowerCase().includes(term),
      ),
    ),
  );
  let matches = $derived.by(() => {
    if (mode.kind !== "edit") return [];
    const { linkedOnly, draft, search } = mode;
    const term = search.trim().toLowerCase();
    return cards.filter(
      (c) => (!linkedOnly || draft.cardIds.includes(c.id)) && c.title.toLowerCase().includes(term),
    );
  });
  let busy = $derived(!!editTheme.pending || !!reviewThemes.pending);
  let suggestion = $derived(
    selected?.pending ?? (selected?.status === "proposed" ? selected : null),
  );
  let stale = $derived(!!suggestion && !validProposalSources(suggestion, byId));
  let accepting = $derived(
    mode.kind === "edit" && !!(mode.original?.pending || mode.original?.status === "proposed"),
  );

  let title = $derived.by(() => {
    if (mode.kind === "edit") return mode.original ? "Edit theme" : "New theme";
    if (mode.kind === "request-review") return "Request proposals";
    if (!selected) return "Living Themes";
    return suggestion ? "Review proposal" : "Theme details";
  });

  function select(id?: string) {
    mode = { kind: "browse" };
    selectedId = id;
    notice = null;
  }

  function back() {
    if (mode.kind === "edit") select(mode.original?.id);
    else if (mode.kind === "request-review") {
      mode = { kind: "browse" };
      notice = null;
    } else onclose();
  }

  function edit(theme?: Theme) {
    const source = theme?.pending ?? theme;
    mode = {
      kind: "edit",
      original: theme,
      draft: source
        ? {
            title: source.title,
            body: source.body,
            // Saved themes already carry active memberships. Only a pending proposal
            // can still reference a source that was archived or removed.
            cardIds: theme?.pending
              ? source.cardIds.filter((id) => byId.has(id))
              : [...source.cardIds],
          }
        : { title: "", body: "", cardIds: [] },
      search: "",
      linkedOnly: false,
      previewing: false,
    };
    notice = null;
  }

  function cite(card: Card) {
    if (mode.kind !== "edit") return;
    if (!mode.draft.cardIds.includes(card.id)) mode.draft.cardIds.push(card.id);
    const title = card.title.replace(/[\\[\]]/g, "\\$&").replace(/\r?\n/g, " ");
    mode.draft.body += `${mode.draft.body ? " " : ""}[${title}](?memory=${card.id})`;
    notice = { kind: "status", text: `Linked and cited “${card.title}”.` };
  }

  async function save(input: ThemeAction) {
    if (busy) return;
    notice = null;
    try {
      const id = await editTheme(input);
      select(input.action === "delete" ? undefined : id);
      if (input.action === "delete") {
        notice = { kind: "status", text: "Theme deleted. Its memories were kept." };
      }
    } catch (e) {
      if (mode.kind === "edit") mode.previewing = false;
      notice = { kind: "error", text: getErrorMessage(e) };
    }
  }

  async function review() {
    notice = null;
    try {
      const count = await reviewThemes();
      mode = { kind: "browse" };
      if (count) query = "";
      notice = {
        kind: "status",
        text: count
          ? `${count} new ${count === 1 ? "proposal" : "proposals"} received.`
          : "No new changes to suggest.",
      };
    } catch (e) {
      notice = { kind: "error", text: getErrorMessage(e) };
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
    <p class="label">{label}</p>
    <h3>{version.title.trim() || "Untitled theme"}</h3>
    <div class="body"><MemoryMarkdown parsed={parseMarkdown(version.body)} /></div>
    {@render members(version.cardIds, "Linked memories")}
  </article>
{/snippet}

{#snippet catalog()}
  <div class="stack">
    {#if loadError}
      <p role="alert">Could not load themes. Reconnect on the board.</p>
    {:else if !ready}
      <p class="hint" role="status">Loading themes…</p>
    {:else}
      <label class="memory-field">
        <span>Find themes</span>
        <input type="search" bind:value={query} placeholder="Title or synthesis" />
      </label>
      {#each ["Review", "Active", "Hidden"] as status (status)}
        {const group = $derived(
          results.filter((t) =>
            status === "Review"
              ? t.pending || t.status === "proposed"
              : !t.pending && t.status === status.toLowerCase(),
          ),
        )}
        {#if group.length}
          <section>
            <h3 class="label">{status} · {group.length}</h3>
            {#each group as theme (theme.id)}
              <CatalogEntry
                name={theme.title}
                count={theme.cardIds.length}
                description={theme.pending
                  ? "Proposed update"
                  : theme.status === "proposed"
                    ? "New proposal"
                    : undefined}
                disabled={busy}
                onclick={() => select(theme.id)}
              />
            {/each}
          </section>
        {/if}
      {/each}
      {#if !results.length}
        <p class="hint">
          {term
            ? "No themes match this search."
            : "Create a theme to connect memories with a short essay, or review suggestions from your board."}
        </p>
      {/if}
    {/if}
  </div>
{/snippet}

{#snippet details(theme: Theme)}
  <div class="stack">
    {#if theme.pending}
      {const proposed = $derived(theme.pending)}
      <div class="comparison">
        <div>
          {@render reading(theme, "Current")}
          {@render members(
            theme.cardIds.filter((id) => !proposed.cardIds.includes(id)),
            "Removed",
          )}
        </div>
        <div>
          {@render reading(
            proposed,
            "Proposed · " + new Date(proposed.proposedAt).toLocaleDateString("de-DE"),
          )}
          {@render members(
            proposed.cardIds.filter((id) => !theme.cardIds.includes(id)),
            "Added",
          )}
        </div>
      </div>
      <p class="hint">
        Keep current dismisses the update. Keep both creates a separate theme. Accept replaces the
        current version.
      </p>
    {:else}
      {@render reading(
        theme,
        theme.status === "proposed"
          ? "New proposal"
          : theme.status === "hidden"
            ? "Hidden theme"
            : "Active theme",
      )}
    {/if}
    {#if suggestion && !cardsReady}
      <p class="hint" role="status">
        Waiting for the latest memories before reviewing this proposal…
      </p>
    {:else if stale}
      <p role="alert">
        A proposed source is no longer linked or available. Edit the proposal to update its
        citations and memories before saving.
      </p>
    {/if}
    <div class="tools">
      <DeleteAction
        disabled={busy}
        ondelete={() => save({ id: theme.id, updatedAt: theme.updatedAt, action: "delete" })}
      >
        Delete “{theme.title}” permanently? Its {theme.cardIds.length} linked {theme.cardIds
          .length === 1
          ? "memory stays"
          : "memories stay"} on the board.
        {#if theme.pending}The proposed update will also be lost.{/if}
      </DeleteAction>
      <button
        type="button"
        class="secondary-button"
        disabled={busy}
        onclick={() =>
          void save({
            id: theme.id,
            updatedAt: theme.updatedAt,
            action: theme.status === "hidden" ? "unhide" : "hide",
          })}
      >
        {theme.status === "hidden" ? "Unhide" : "Hide"}
      </button>
      {#if theme.status === "active" && theme.cardIds.length}
        <button
          type="button"
          class="tool-button show"
          title="Replace filters and show this theme on the board"
          disabled={busy}
          onclick={() => onhighlight(theme)}
        >
          Show on board
        </button>
      {/if}
    </div>
    {#if theme.pending}<p class="hint">
        Hiding this theme also dismisses the proposed update.
      </p>{/if}
  </div>
{/snippet}

{#snippet writing(version: ThemeDraft)}
  <label class="memory-field">
    <span>Title</span><input required bind:value={version.title} disabled={busy} />
  </label>
  <label class="memory-field">
    <span>Synthesis · Markdown</span><textarea rows="6" bind:value={version.body} disabled={busy}
    ></textarea>
  </label>
{/snippet}

{#snippet links(editing: EditMode)}
  <fieldset disabled={busy}>
    <legend>Linked memories · {editing.draft.cardIds.length}</legend>
    <p class="hint">
      Select memories to link them. Cite also inserts a Markdown link at the end of the synthesis.
    </p>
    <label class="memory-field">
      <input
        type="search"
        aria-label="Find memories"
        placeholder="Find by title"
        bind:value={editing.search}
      />
    </label>
    <label class="choice">
      <input type="checkbox" bind:checked={editing.linkedOnly} />
      Linked only
    </label>
    <div class="choices">
      {#each matches as card (card.id)}
        <div class="row">
          <label class="choice">
            <input
              type="checkbox"
              checked={editing.draft.cardIds.includes(card.id)}
              onchange={() => {
                editing.draft.cardIds = toggled(editing.draft.cardIds, card.id);
                if (notice?.kind === "status") notice = null;
              }}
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
        <p class="hint">No matching memories.</p>
      {/each}
    </div>
  </fieldset>
{/snippet}

<ManagerDialog
  section={mode.kind !== "browse" || selected ? "Living Themes" : "Board tools"}
  {title}
  {busy}
  message={notice?.kind === "status" ? notice.text : ""}
  failure={notice?.kind === "error" ? notice.text : ""}
  oncancel={back}
  done={mode.kind === "browse"}
  wide={mode.kind === "edit" || (mode.kind === "browse" && !!selected?.pending)}
>
  {#if mode.kind === "edit"}
    <LivePreview bind:reading={mode.previewing}>
      <div class="stack">
        <form
          class="stack"
          id={formId}
          onsubmit={(e) => {
            e.preventDefault();
            if (mode.kind !== "edit" || !mode.draft.title.trim()) return;
            void save(
              mode.original
                ? {
                    action: "save",
                    id: mode.original.id,
                    updatedAt: mode.original.updatedAt,
                    draft: mode.draft,
                  }
                : { action: "create", draft: mode.draft },
            );
          }}
        >
          {@render writing(mode.draft)}
        </form>
        <!-- Enter in the source search must not submit the theme form. -->
        {@render links(mode)}
      </div>
      {#snippet preview()}
        {#if mode.kind === "edit"}
          {@render reading(mode.draft, accepting ? "Proposed reading" : "Draft")}
        {/if}
      {/snippet}
    </LivePreview>
  {:else if mode.kind === "request-review"}
    <div class="stack">
      <strong>Ask OpenCode to suggest new themes and updates?</strong>
      <p class="hint">
        This sends {cards.length} active {cards.length === 1 ? "memory" : "memories"}, existing
        themes and link decisions to OpenCode. You can compare and edit each proposal before
        accepting it.
      </p>
    </div>
  {:else if selected}
    {@render details(selected)}
  {:else}
    {@render catalog()}
  {/if}

  {#snippet actions()}
    {#if mode.kind === "edit"}
      <button type="button" class="secondary-button" disabled={busy} onclick={back}>Cancel</button>
      <button
        type="submit"
        form={formId}
        class="card-button"
        disabled={busy || !mode.draft.title.trim()}
      >
        {busy ? "Saving…" : accepting ? "Accept & save" : "Save theme"}
      </button>
    {:else if mode.kind === "request-review"}
      <button type="button" class="secondary-button" disabled={busy} onclick={back}>Cancel</button>
      <button
        type="button"
        class="card-button"
        disabled={busy || !ready || loadError || !cards.length}
        onclick={review}
      >
        {reviewThemes.pending ? "Reviewing…" : "Request proposals"}
      </button>
    {:else if selected}
      {const theme = $derived(selected)}
      {const target = $derived({ id: theme.id, updatedAt: theme.updatedAt })}
      <button type="button" class="tool-button all" disabled={busy} onclick={() => select()}>
        All themes
      </button>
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
          disabled={busy || !cardsReady || stale}
          onclick={() => void save({ ...target, action: "split" })}
        >
          Keep both
        </button>
      {/if}
      <button
        type="button"
        class={suggestion ? "secondary-button" : "card-button"}
        disabled={busy || (!!theme.pending && !cardsReady)}
        onclick={() => edit(theme)}
      >
        {theme.pending ? "Edit & save" : "Edit"}
      </button>
      {#if suggestion}
        <button
          type="button"
          class="card-button"
          disabled={busy || !cardsReady || stale}
          onclick={() => void save({ ...target, action: "accept" })}
        >
          Accept
        </button>
      {/if}
    {:else}
      <button
        type="button"
        class="secondary-button"
        disabled={busy || !ready || loadError || !cards.length}
        onclick={() => {
          notice = null;
          mode = { kind: "request-review" };
        }}
      >
        Review themes
      </button>
      <button
        type="button"
        class="card-button"
        disabled={busy || !ready || loadError}
        onclick={() => edit()}
      >
        New theme
      </button>
    {/if}
  {/snippet}
</ManagerDialog>

<style>
  .comparison {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1.5rem;
  }

  .comparison > :last-child {
    border-left: 1px solid var(--hairline);
    padding-left: 1.5rem;
  }

  .tools,
  .row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }

  .tools {
    flex-wrap: wrap;
    border-top: 1px solid var(--hairline);
    padding-top: 1rem;
  }

  .show {
    margin-left: auto;
  }
  .all {
    margin-right: auto;
  }

  .row {
    border-top: 1px solid var(--hairline);
    padding-block: 0.35rem;
  }

  .row label {
    flex: 1;
  }

  fieldset .memory-field {
    margin-top: 0.75rem;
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
    padding-block: 0.35rem;
  }

  h3,
  .label {
    margin: 0 0 0.6rem;
  }
  h4.label {
    margin-top: 1rem;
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
