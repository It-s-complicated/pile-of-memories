<script lang="ts">
  import {
    labelKindSchema,
    MAX_LABEL_LENGTH,
    MAX_LABEL_DESCRIPTION_LENGTH,
    type LabelKind,
    type ManagedLabel,
    type saveLabelSchema,
  } from "#lib/labels.js";
  import type { RemoteFormEnhanceInstance } from "$app/server";
  import type { z } from "zod";
  import { saveLabel, deleteLabel, mergeLabels } from "#lib/labels.remote.js";
  import { toggled } from "#lib/memory-filters.svelte.js";
  import { getErrorMessage } from "#lib/errors.js";
  import LabelBadge from "./LabelBadge.svelte";
  import LivePreview from "./LivePreview.svelte";
  import ManagerDialog from "./ManagerDialog.svelte";
  import CatalogEntry from "./CatalogEntry.svelte";
  import DeleteAction from "./DeleteAction.svelte";

  let {
    labels,
    ready,
    loadError,
    connected,
    onreconnect,
    onclose,
  }: {
    labels: ManagedLabel[];
    ready: boolean;
    loadError: boolean;
    connected: boolean;
    onreconnect: () => Promise<void>;
    onclose: () => void;
  } = $props();

  const formId = $props.id();
  let filter = $state<LabelKind>("tag");
  let query = $state("");
  let term = $derived(query.trim().toLowerCase());
  let group = $derived(labels.filter((label) => label.kind === filter));
  let results = $derived(
    group.filter(
      (label) =>
        label.name.toLowerCase().includes(term) || label.description.toLowerCase().includes(term),
    ),
  );

  type MergeView = {
    kind: "merge";
    step: "select" | "review";
    sourceSearch: string;
    sourceIds: string[];
    targetId: string;
    newName: string;
    description: string;
  };
  type View = { kind: "catalog" } | { kind: "edit"; id?: string; previewing: boolean } | MergeView;
  type Notice = { kind: "status" | "error"; text: string };

  let view = $state<View>({ kind: "catalog" });
  let notice = $state<Notice | null>(null);
  let editingId = $derived(view.kind === "edit" ? view.id : undefined);
  let editing = $derived(editingId ? labels.find((label) => label.id === editingId) : undefined);
  let removed = $derived(!!editingId && !editing);
  let labelForm = $derived(editingId ? saveLabel.for(editingId) : saveLabel);
  let name = $derived(labelForm.fields.name.value()?.trim());
  let kind = $derived(labelForm.fields.kind.value() ?? filter);
  let busy = $derived(labelForm.pending > 0 || deleteLabel.pending > 0 || mergeLabels.pending > 0);
  let available = $derived(ready && !loadError && !busy && !removed);

  let mergeView = $derived(view.kind === "merge" ? view : undefined);
  let choices = $derived(
    mergeView
      ? group.filter((label) =>
          label.name.toLowerCase().includes(mergeView.sourceSearch.trim().toLowerCase()),
        )
      : [],
  );
  let sources = $derived(
    mergeView ? group.filter(({ id }) => mergeView.sourceIds.includes(id)) : [],
  );
  let target = $derived(
    mergeView?.targetId ? group.find(({ id }) => id === mergeView.targetId) : undefined,
  );
  let targetName = $derived(
    mergeView ? (mergeView.targetId ? target?.name : mergeView.newName.trim()) : undefined,
  );
  let canMerge = $derived(
    !!mergeView &&
      !!sources.length &&
      sources.length === mergeView.sourceIds.length &&
      !!targetName &&
      !mergeView.sourceIds.includes(mergeView.targetId),
  );

  let title = $derived.by(() => {
    if (view.kind === "catalog") return "Tags & topics";
    if (view.kind === "merge") return view.step === "review" ? "Review merge" : `Merge ${filter}s`;
    return `${view.id ? "Edit" : "New"} ${filter}`;
  });

  function clearError() {
    if (notice?.kind === "error") notice = null;
  }

  function showCatalog() {
    labelForm.element?.reset();
    view = { kind: "catalog" };
    notice = null;
  }

  function back() {
    if (view.kind === "merge" && view.step === "review") view.step = "select";
    else if (view.kind === "catalog") onclose();
    else showCatalog();
  }

  function finish(text: string) {
    showCatalog();
    query = "";
    notice = { kind: "status", text };
    if (!connected) void onreconnect();
  }

  function edit(label?: ManagedLabel) {
    view = { kind: "edit", id: label?.id, previewing: false };
    labelForm.fields.set({
      id: label?.id,
      name: label?.name ?? "",
      kind: label?.kind ?? filter,
      description: label?.description ?? "",
    });
    notice = null;
  }

  function startMerge() {
    notice = null;
    view = {
      kind: "merge",
      step: "select",
      sourceSearch: "",
      sourceIds: [],
      targetId: "",
      newName: "",
      description: "",
    };
  }

  async function save(
    form: RemoteFormEnhanceInstance<z.input<typeof saveLabelSchema>, ManagedLabel>,
  ) {
    if (form.pending > 1 || !ready || loadError || removed) return;
    clearError();
    try {
      if (!(await form.submit().updates())) {
        if (view.kind === "edit") view.previewing = false;
        notice = {
          kind: "error",
          text:
            form.fields
              .allIssues()
              ?.map((issue) => issue.message)
              .join(" ") || "Check the label and try again.",
        };
        return;
      }
      filter = form.result?.kind ?? kind;
      finish(form.result ? `Saved “${form.result.name}”.` : "Label saved.");
    } catch (caught) {
      if (view.kind === "edit") view.previewing = false;
      notice = {
        kind: "error",
        text: getErrorMessage(caught, "Could not save. Please try again."),
      };
    }
  }

  async function merge() {
    if (view.kind !== "merge" || !available || !canMerge || !targetName) return;
    const { sourceIds, targetId, description } = view;
    const name = targetName;
    clearError();
    try {
      await mergeLabels({
        kind: filter,
        sourceIds,
        target: targetId ? { id: targetId } : { name, description },
      });
      finish(`Merged into “${name}”.`);
    } catch (caught) {
      if (view.kind === "merge") view.step = "select";
      notice = {
        kind: "error",
        text: getErrorMessage(caught, "Could not merge. Please try again."),
      };
    }
  }

  async function remove() {
    if (!editing || !available) return;
    const { id, name } = editing;
    clearError();
    try {
      await deleteLabel({ id });
      finish(`Deleted “${name}”. Its memories were kept.`);
    } catch (caught) {
      notice = {
        kind: "error",
        text: getErrorMessage(caught, "Could not delete. Please try again."),
      };
    }
  }
</script>

{#snippet catalog()}
  <div class="stack">
    <div class="kinds" role="group" aria-label="Label type">
      {#each labelKindSchema.options as type (type)}
        <button
          type="button"
          class="tool-button"
          aria-pressed={filter === type}
          onclick={() => {
            filter = type;
            notice = null;
            query = "";
          }}
        >
          {type === "tag" ? "Tags" : "Topics"} · {labels.filter((label) => label.kind === type)
            .length}
        </button>
      {/each}
    </div>
    <label class="memory-field">
      <span>Find {filter}s</span>
      <input type="search" bind:value={query} placeholder="Name or description" />
    </label>
    <div>
      {#each results as label (label.id)}
        <CatalogEntry
          name={label.name}
          kind={label.kind}
          count={label.usageCount}
          description={label.description || "No description yet"}
          disabled={busy}
          onclick={() => edit(label)}
        />
      {:else}
        <p class="hint">
          {term
            ? `No ${filter}s match this search.`
            : `No ${filter}s yet. Create one to get started.`}
        </p>
      {/each}
    </div>
  </div>
{/snippet}

{#snippet editor()}
  <form class="stack" id={formId} {...labelForm.enhance(save)} oninput={clearError}>
    {#if editingId}<input {...labelForm.fields.id.as("hidden", editingId)} />{/if}
    <label class="memory-field">
      <span>Name</span>
      <input
        {...labelForm.fields.name.as("text")}
        maxlength={MAX_LABEL_LENGTH}
        required
        disabled={busy}
      />
    </label>
    <label class="memory-field">
      <span>Type</span>
      <select {...labelForm.fields.kind.as("select", filter)} disabled={busy}>
        <option value="tag">Tag — broad area</option>
        <option value="topic">Topic — specific subject</option>
      </select>
    </label>
    <label class="memory-field">
      <span>Enrichment description</span>
      <textarea
        {...labelForm.fields.description.as("text", "")}
        rows="5"
        maxlength={MAX_LABEL_DESCRIPTION_LENGTH}
        disabled={busy}
        aria-describedby={`${formId}-help`}></textarea>
    </label>
    <p id={`${formId}-help`} class="hint">
      Describe what belongs here. Leave this blank to suggest labels by name alone.
    </p>
    {#if editing}
      <p class="hint">
        Renaming “{editing.name}” or changing its type updates every assignment, including archived
        memories.
      </p>
    {/if}
  </form>
{/snippet}

{#snippet sourceList(merge: MergeView)}
  <fieldset disabled={busy}>
    <legend>Replace {filter}s · {sources.length} selected</legend>
    <label class="memory-field">
      <input
        type="search"
        aria-label={`Find ${filter}s to replace`}
        placeholder="Find by name"
        bind:value={merge.sourceSearch}
      />
    </label>
    {#if sources.length !== merge.sourceIds.length}
      <p role="alert">A selected {filter} is no longer available.</p>
      <button type="button" class="secondary-button" onclick={() => (merge.sourceIds = [])}>
        Clear selection
      </button>
    {/if}
    <div class="choices">
      {#each choices as label (label.id)}
        <label class="choice">
          <input
            type="checkbox"
            checked={merge.sourceIds.includes(label.id)}
            onchange={() => (merge.sourceIds = toggled(merge.sourceIds, label.id))}
            disabled={label.id === merge.targetId}
          />
          {label.name}
          <span class="usage">
            {label.usageCount}
            {label.usageCount === 1 ? "memory" : "memories"}
          </span>
        </label>
      {:else}<p class="hint">No matching {filter}s.</p>
      {/each}
    </div>
  </fieldset>
{/snippet}

{#snippet destination(merge: MergeView)}
  <label class="memory-field">
    <span>Merge into</span>
    <select bind:value={merge.targetId} disabled={busy} oninput={clearError}>
      <option value="">New {filter}</option>
      {#each group as label (label.id)}
        <option value={label.id} disabled={merge.sourceIds.includes(label.id)}>{label.name}</option>
      {/each}
    </select>
  </label>
  {#if !merge.targetId}
    <label class="memory-field">
      <span>New {filter} name</span>
      <input
        bind:value={merge.newName}
        oninput={clearError}
        maxlength={MAX_LABEL_LENGTH}
        required
        disabled={busy}
      />
    </label>
    <label class="memory-field">
      <span>Enrichment description</span>
      <textarea
        bind:value={merge.description}
        rows="3"
        maxlength={MAX_LABEL_DESCRIPTION_LENGTH}
        disabled={busy}></textarea>
    </label>
  {:else}
    <p class="hint">The existing {filter} keeps its name and description.</p>
  {/if}
{/snippet}

{#snippet reviewMerge(merge: MergeView)}
  <div class="stack">
    {#if canMerge}
      <p class="hint">
        Active and archived memories keep one copy of “{targetName}”. Merging permanently deletes
        the replaced {sources.length === 1
          ? filter + " and its description"
          : filter + "s and their descriptions"}.
      </p>
      <div>
        <h3 class="label">Replace</h3>
        {#each sources as source (source.id)}
          <div class="summary">
            <LabelBadge name={source.name} kind={source.kind} />
            <span class="usage">
              {source.usageCount}
              {source.usageCount === 1 ? "memory" : "memories"}
            </span>
          </div>
        {/each}
      </div>
      <div>
        <h3 class="label">Keep one {filter}</h3>
        <LabelBadge name={targetName ?? ""} kind={filter} />
        <p class="hint">{(target?.description ?? merge.description) || "No description"}</p>
      </div>
    {:else}
      <p role="alert">Your selection changed. Go back and choose the {filter}s again.</p>
    {/if}
  </div>
{/snippet}

<ManagerDialog
  section={view.kind === "catalog" ? "Board tools" : "Tags & topics"}
  {title}
  wide={view.kind === "edit" || (view.kind === "merge" && view.step === "select")}
  {busy}
  done={view.kind === "catalog"}
  oncancel={back}
  message={notice?.kind === "status" ? notice.text : ""}
  failure={removed
    ? "This label was removed. Copy any edits into a new label."
    : notice?.kind === "error"
      ? notice.text
      : ""}
>
  {#if loadError || (ready && !connected)}
    <div class="connection">
      {#if loadError}<p role="alert">Could not load your labels.</p>
      {:else}<p role="status">Live updates paused. Showing the last received catalog.</p>{/if}
      <button type="button" class="secondary-button" disabled={busy} onclick={onreconnect}>
        Reconnect
      </button>
    </div>
  {/if}
  {#if view.kind === "catalog"}
    {#if ready && !loadError}
      {@render catalog()}
    {:else if !loadError}
      <p class="hint" role="status">Loading tags and topics…</p>
    {/if}
  {:else if view.kind === "merge"}
    {#if view.step === "review"}
      {@render reviewMerge(view)}
    {:else}
      <LivePreview>
        <div class="stack">
          {@render sourceList(view)}
          {@render destination(view)}
        </div>
        {#snippet preview()}
          {#if canMerge && mergeView}
            {@render reviewMerge(mergeView)}
          {:else}
            <p class="hint">
              {sources.length
                ? "Choose an existing destination or name a new one."
                : `Select the ${filter}s to replace.`}
            </p>
          {/if}
        {/snippet}
      </LivePreview>
    {/if}
  {:else}
    <LivePreview bind:reading={view.previewing}>
      {@render editor()}
      {#snippet preview()}
        <div class="stack">
          {#if editing}
            <div>
              <h4 class="label">Current {editing.kind}</h4>
              <LabelBadge name={editing.name} kind={editing.kind} />
              <p class="hint">{editing.description || "No description"}</p>
            </div>
          {/if}
          <div>
            <h4 class="label">Draft {kind}</h4>
            {#if name}
              <LabelBadge {name} {kind} />
              <p class="hint">
                {labelForm.fields.description.value()?.trim() ||
                  "Suggestions will use the name alone."}
              </p>
            {:else}
              <p class="hint">Enter a name to preview the {kind}.</p>
            {/if}
          </div>
          {#if editing}
            <p class="hint">
              Used on {editing.usageCount}
              {editing.usageCount === 1 ? "memory" : "memories"}. This count includes archived
              memories.
            </p>
          {/if}
        </div>
      {/snippet}
    </LivePreview>
  {/if}

  {#snippet actions()}
    {#if view.kind === "catalog"}
      <button
        type="button"
        class="secondary-button"
        onclick={startMerge}
        disabled={!available || !group.length}
      >
        Merge {filter}s
      </button>
      <button type="button" class="card-button" onclick={() => edit()} disabled={!available}>
        New {filter}
      </button>
    {:else if view.kind === "merge" && view.step === "review"}
      <button type="button" class="secondary-button" onclick={back} disabled={busy}>Back</button>
      <button type="button" class="card-button" onclick={merge} disabled={!available || !canMerge}>
        {busy ? "Merging…" : `Merge ${filter}s`}
      </button>
    {:else}
      {#if view.kind === "edit" && view.id}
        <div class="delete">
          <DeleteAction disabled={!available} ondelete={remove}>
            {#if editing}
              Remove “{editing.name}” from {editing.usageCount}
              {editing.usageCount === 1 ? "memory" : "memories"}, including archived ones? The
              memories stay. Deleting the {editing.kind} cannot be undone.
            {:else}
              This label was removed.
            {/if}
          </DeleteAction>
        </div>
      {/if}
      <button type="button" class="secondary-button" onclick={back} disabled={busy}>Cancel</button>
      {#if view.kind === "merge"}
        <button
          type="button"
          class="card-button"
          onclick={() => {
            if (view.kind === "merge") view.step = "review";
          }}
          disabled={!available || !canMerge}
        >
          Review merge
        </button>
      {:else}
        <button type="submit" form={formId} class="card-button" disabled={!available || !name}>
          {busy ? "Saving…" : view.id ? "Save changes" : `Create ${kind}`}
        </button>
      {/if}
    {/if}
  {/snippet}
</ManagerDialog>

<style>
  .kinds {
    display: flex;
    gap: 0.5rem;
  }

  h3.label,
  h4.label {
    margin: 0 0 0.6rem;
  }

  .usage {
    margin-left: auto;
    white-space: nowrap;
    color: var(--muted);
    font: 0.8rem var(--font-label);
  }

  .summary,
  .connection {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    justify-content: space-between;
    padding-block: 0.6rem;
    border-bottom: 1px solid var(--hairline);
  }

  .delete {
    margin-right: auto;
  }
</style>
