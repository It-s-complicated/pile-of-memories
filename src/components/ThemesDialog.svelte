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
  import ReviewAction from "./ReviewAction.svelte";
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

  const formId = $props.id();
  let selected = $derived(themes.find((t) => t.id === selectedId));
  let byId = $derived(new Map(cards.map((c) => [c.id, c])));
  let draft = $state<ThemeDraft>();
  let original = $state.raw<Theme>();
  let requesting = $state(false);
  let proposals = $derived(themes.filter((theme) => theme.pending || theme.status === "proposed"));
  let queue = $state.raw<string[]>([]);
  let inReview = $derived(!!selected && queue.includes(selected.id));
  let upcoming = $derived(
    proposals.filter((theme) => queue.includes(theme.id) && theme.id !== selectedId),
  );
  let query = $state("");
  let term = $derived(query.trim().toLowerCase());
  let results = $derived(
    themes.filter((theme) =>
      [theme.title, theme.body, theme.pending?.title, theme.pending?.body].some((text) =>
        text?.toLowerCase().includes(term),
      ),
    ),
  );
  let search = $state("");
  let linkedOnly = $state(false);
  let matches = $derived(
    cards.filter(
      (c) =>
        (!linkedOnly || draft?.cardIds.includes(c.id)) &&
        c.title.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  );
  let message = $state("");
  let failure = $state("");
  let busy = $derived(!!editTheme.pending || !!reviewThemes.pending);
  let suggestion = $derived(
    selected?.pending ?? (selected?.status === "proposed" ? selected : null),
  );
  let stale = $derived(!!suggestion && !validProposalSources(suggestion, byId));
  let accepting = $derived(original?.pending || original?.status === "proposed");

  let title = $derived.by(() => {
    if (draft) return original ? "Edit theme" : "New theme";
    if (requesting) return "Request proposals";
    if (!selected) return "Living Themes";
    if (inReview) return `Review proposals · ${upcoming.length + 1} left`;
    return suggestion ? "Review proposal" : "Theme details";
  });

  function select(id?: string, reviewIds: string[] = []) {
    queue = reviewIds;
    draft = undefined;
    selectedId = id;
    failure = message = "";
  }

  function reviewProposals(items: Theme[]) {
    select(
      items[0]?.id,
      items.map((theme) => theme.id),
    );
    if (!items.length) message = "Review finished. Skipped proposals are still available.";
  }

  function back() {
    if (draft) select(original?.id, queue);
    else if (inReview) select();
    else if (requesting) {
      requesting = false;
      failure = "";
    } else onclose();
  }

  function edit(theme?: Theme) {
    if (!theme) queue = [];
    original = theme;
    const source = theme?.pending ?? theme;
    draft = source
      ? {
          title: source.title,
          body: source.body,
          // Saved themes already carry active memberships. Only a pending proposal
          // can still reference a source that was archived or removed.
          cardIds: theme?.pending
            ? source.cardIds.filter((id) => byId.has(id))
            : [...source.cardIds],
        }
      : { title: "", body: "", cardIds: [] };
    linkedOnly = false;
    failure = message = search = "";
  }

  function cite(card: Card) {
    if (!draft) return;
    if (!draft.cardIds.includes(card.id)) draft.cardIds.push(card.id);
    const title = card.title.replace(/[\\[\]]/g, "\\$&").replace(/\r?\n/g, " ");
    draft.body += `${draft.body ? " " : ""}[${title}](?memory=${card.id})`;
    message = `Linked and cited “${card.title}”.`;
  }

  async function save(input: ThemeAction) {
    if (busy) return;
    failure = message = "";
    const advance = inReview;
    try {
      const id = await editTheme(input);
      if (advance) {
        reviewProposals(upcoming);
        if (queue.length) message = "Decision saved. The next proposal is ready.";
        return;
      }
      select(input.action === "delete" ? undefined : id);
      if (input.action === "delete") message = "Theme deleted. Its memories were kept.";
    } catch (e) {
      failure = getErrorMessage(e);
    }
  }

  async function review() {
    failure = message = "";
    try {
      const count = await reviewThemes();
      requesting = false;
      if (count) query = "";
      message = count
        ? `${count} new ${count === 1 ? "proposal" : "proposals"} received.`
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
    <p class="label">{label}</p>
    <h3>{version.title}</h3>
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
      {#if proposals.length}
        <ReviewAction
          label="Review pending proposals"
          count={proposals.length}
          disabled={busy}
          onclick={() => reviewProposals(proposals)}
        />
      {/if}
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

{#snippet links(version: ThemeDraft)}
  <fieldset disabled={busy}>
    <legend>Linked memories · {version.cardIds.length}</legend>
    <p class="hint">
      Select memories to link them. Cite also inserts a Markdown link at the end of the synthesis.
    </p>
    <label class="memory-field">
      <input
        type="search"
        aria-label="Find memories"
        placeholder="Find by title"
        bind:value={search}
      />
    </label>
    <label class="choice">
      <input type="checkbox" bind:checked={linkedOnly} />
      Linked only
    </label>
    <div class="choices">
      {#each matches as card (card.id)}
        <div class="row">
          <label class="choice">
            <input
              type="checkbox"
              checked={version.cardIds.includes(card.id)}
              onchange={() => {
                version.cardIds = toggled(version.cardIds, card.id);
                message = "";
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
  section={draft || selected || requesting ? "Living Themes" : "Board tools"}
  {title}
  {busy}
  {message}
  {failure}
  oncancel={back}
  done={!draft && !requesting && !inReview}
  wide={!!selected?.pending && !draft}
>
  {#if draft}
    <div class="stack">
      <form
        class="stack"
        id={formId}
        onsubmit={(e) => {
          e.preventDefault();
          if (!draft?.title.trim()) return;
          void save(
            original
              ? { action: "save", id: original.id, updatedAt: original.updatedAt, draft }
              : { action: "create", draft },
          );
        }}
      >
        {@render writing(draft)}
      </form>
      <!-- Enter in the source search must not submit the theme form. -->
      {@render links(draft)}
    </div>
  {:else if requesting}
    <div class="stack">
      <strong>Ask OpenCode to suggest new themes and updates?</strong>
      <p class="hint">
        This sends {cards.length} active {cards.length === 1 ? "memory" : "memories"}, existing
        themes and link decisions to OpenCode. You can compare and edit each proposal before
        accepting it.
      </p>
    </div>
  {:else if selected}
    {#if inReview}
      <p class="hint queue-note">
        {suggestion
          ? "A decision opens the next proposal. Skip leaves this one pending."
          : "This proposal has already been resolved. Skip to continue."}
      </p>
    {/if}
    {@render details(selected)}
  {:else}
    {@render catalog()}
  {/if}

  {#snippet actions()}
    {#if draft}
      <button type="button" class="secondary-button" disabled={busy} onclick={back}>Cancel</button>
      <button
        type="submit"
        form={formId}
        class="card-button"
        disabled={busy || !draft.title.trim()}
      >
        {busy ? "Saving…" : accepting ? "Accept & save" : "Save theme"}
      </button>
    {:else if requesting}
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
        {inReview ? "Stop" : "All themes"}
      </button>
      {#if inReview}
        <button
          type="button"
          class="tool-button"
          disabled={busy}
          onclick={() => reviewProposals(upcoming)}
        >
          Skip
        </button>
      {/if}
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
          message = failure = "";
          requesting = true;
        }}
      >
        Ask for suggestions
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
  .queue-note {
    padding-bottom: 1rem;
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
