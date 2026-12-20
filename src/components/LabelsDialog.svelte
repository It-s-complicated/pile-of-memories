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
  import ReviewAction from "./ReviewAction.svelte";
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

  const tasks = ["Missing descriptions", "Unused labels"] as const;
  type Task = (typeof tasks)[number];
  let groups = $derived({
    "Missing descriptions": group.filter((label) => !label.description),
    "Unused labels": group.filter((label) => !label.usageCount),
  });
  let queue = $state.raw<{ task: Task; ids: string[] }>();
  let upcoming = $derived(
    queue
      ? groups[queue.task].filter(
          (label) => queue?.ids.includes(label.id) && label.id !== editingId,
        )
      : [],
  );

  let page = $state<"catalog" | "edit" | "merge">("catalog");
  let confirming = $state(false);
  let editingId = $state<string>();
  let editing = $derived(labels.find((label) => label.id === editingId));
  let removed = $derived(!!editingId && !editing);
  let labelForm = $derived(editingId ? saveLabel.for(editingId) : saveLabel);
  let kind = $derived(labelForm.fields.kind.value() ?? filter);
  let failure = $state("");
  let message = $state("");
  let busy = $derived(labelForm.pending > 0 || deleteLabel.pending > 0 || mergeLabels.pending > 0);
  let available = $derived(ready && !loadError && !busy && !removed);

  let sourceSearch = $state("");
  let choices = $derived(
    group.filter((label) => label.name.toLowerCase().includes(sourceSearch.trim().toLowerCase())),
  );
  let sourceIds = $state<string[]>([]);
  let targetId = $state("");
  let newName = $state("");
  let description = $state("");
  let sources = $derived(group.filter(({ id }) => sourceIds.includes(id)));
  let target = $derived(group.find(({ id }) => id === targetId));
  let targetName = $derived(targetId ? target?.name : newName.trim());
  let canMerge = $derived(
    !!sources.length &&
      sources.length === sourceIds.length &&
      !!targetName &&
      !sourceIds.includes(targetId),
  );

  let title = $derived.by(() => {
    if (page === "catalog") return "Tags & topics";
    if (queue) return `Review ${filter} · ${upcoming.length + 1} left`;
    if (page === "merge") return confirming ? "Review merge" : `Merge ${filter}s`;
    return `${editingId ? "Edit" : "New"} ${filter}`;
  });

  let saveText = $derived.by(() => {
    if (busy) return "Saving…";
    if (queue) return upcoming.length ? "Save & next" : "Save & finish";
    return editingId ? "Save changes" : `Create ${kind}`;
  });

  function showCatalog() {
    labelForm.element?.reset();
    editingId = undefined;
    page = "catalog";
    queue = undefined;
    confirming = false;
    failure = message = "";
  }

  function back() {
    if (confirming) confirming = false;
    else if (page === "catalog") onclose();
    else showCatalog();
  }

  function reviewLabels(task: Task, labels: ManagedLabel[]) {
    const next = labels[0];
    if (!next) {
      showCatalog();
      message = "Review finished. Skipped labels are unchanged.";
      return;
    }
    queue = { task, ids: labels.map((label) => label.id) };
    edit(next);
  }

  function finish(text: string) {
    if (queue) reviewLabels(queue.task, upcoming);
    else {
      showCatalog();
      query = "";
    }
    message = message ? text + " " + message : text;
    if (!connected) void onreconnect();
  }

  function edit(label?: ManagedLabel) {
    editingId = label?.id;
    labelForm.fields.set({
      id: label?.id,
      name: label?.name ?? "",
      kind: label?.kind ?? filter,
      description: label?.description ?? "",
    });
    failure = message = "";
    page = "edit";
  }

  function startMerge() {
    sourceIds = [];
    sourceSearch = targetId = newName = description = failure = message = "";
    page = "merge";
  }

  async function save(
    form: RemoteFormEnhanceInstance<z.input<typeof saveLabelSchema>, ManagedLabel>,
  ) {
    if (form.pending > 1 || !ready || loadError || removed) return;
    failure = "";
    try {
      if (!(await form.submit().updates())) {
        failure =
          form.fields
            .allIssues()
            ?.map((issue) => issue.message)
            .join(" ") || "Check the label and try again.";
        return;
      }
      if (!queue) filter = form.result?.kind ?? kind;
      finish(form.result ? `Saved “${form.result.name}”.` : "Label saved.");
    } catch (caught) {
      failure = getErrorMessage(caught, "Could not save. Please try again.");
    }
  }

  async function merge() {
    if (!available || !canMerge || !targetName) return;
    const name = targetName;
    failure = "";
    try {
      await mergeLabels({
        kind: filter,
        sourceIds,
        target: targetId ? { id: targetId } : { name, description },
      });
      finish(`Merged into “${name}”.`);
    } catch (caught) {
      confirming = false;
      failure = getErrorMessage(caught, "Could not merge. Please try again.");
    }
  }

  async function remove() {
    if (!editing || !available) return;
    const { id, name } = editing;
    failure = "";
    try {
      await deleteLabel({ id });
      finish(`Deleted “${name}”. Its memories were kept.`);
    } catch (caught) {
      failure = getErrorMessage(caught, "Could not delete. Please try again.");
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
            message = query = "";
          }}
        >
          {type === "tag" ? "Tags" : "Topics"} · {labels.filter((label) => label.kind === type)
            .length}
        </button>
      {/each}
    </div>
    {#if group.length}
      <section>
        <h3 class="label">Review {filter}s</h3>
        <div class="queues">
          {#each tasks as task (task)}
            <ReviewAction
              label={task}
              count={groups[task].length}
              disabled={!available}
              onclick={() => reviewLabels(task, groups[task])}
            />
          {/each}
        </div>
      </section>
    {/if}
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
  <form class="stack" id={formId} {...labelForm.enhance(save)} oninput={() => (failure = "")}>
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

{#snippet sourceList()}
  <fieldset disabled={busy}>
    <legend>Replace {filter}s · {sources.length} selected</legend>
    <label class="memory-field">
      <input
        type="search"
        aria-label={`Find ${filter}s to replace`}
        placeholder="Find by name"
        bind:value={sourceSearch}
      />
    </label>
    {#if sources.length !== sourceIds.length}
      <p role="alert">A selected {filter} is no longer available.</p>
      <button type="button" class="secondary-button" onclick={() => (sourceIds = [])}>
        Clear selection
      </button>
    {/if}
    <div class="choices">
      {#each choices as label (label.id)}
        <label class="choice">
          <input
            type="checkbox"
            checked={sourceIds.includes(label.id)}
            onchange={() => (sourceIds = toggled(sourceIds, label.id))}
            disabled={label.id === targetId}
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

{#snippet destination()}
  <label class="memory-field">
    <span>Merge into</span>
    <select bind:value={targetId} disabled={busy} oninput={() => (failure = "")}>
      <option value="">New {filter}</option>
      {#each group as label (label.id)}
        <option value={label.id} disabled={sourceIds.includes(label.id)}>{label.name}</option>
      {/each}
    </select>
  </label>
  {#if !targetId}
    <label class="memory-field">
      <span>New {filter} name</span>
      <input
        bind:value={newName}
        oninput={() => (failure = "")}
        maxlength={MAX_LABEL_LENGTH}
        required
        disabled={busy}
      />
    </label>
    <label class="memory-field">
      <span>Enrichment description</span>
      <textarea
        bind:value={description}
        rows="3"
        maxlength={MAX_LABEL_DESCRIPTION_LENGTH}
        disabled={busy}></textarea>
    </label>
  {:else}
    <p class="hint">The existing {filter} keeps its name and description.</p>
  {/if}
{/snippet}

{#snippet reviewMerge()}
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
            <strong>{source.name}</strong>
            <span class="usage">
              {source.usageCount}
              {source.usageCount === 1 ? "memory" : "memories"}
            </span>
          </div>
        {/each}
      </div>
      <div>
        <h3 class="label">Keep one {filter}</h3>
        <strong>{targetName}</strong>
        <p class="hint">{(target?.description ?? description) || "No description"}</p>
      </div>
    {:else}
      <p role="alert">Your selection changed. Go back and choose the {filter}s again.</p>
    {/if}
  </div>
{/snippet}

<ManagerDialog
  section={queue?.task ?? (page === "catalog" ? "Board tools" : "Tags & topics")}
  {title}
  {busy}
  done={page === "catalog"}
  oncancel={back}
  {message}
  failure={removed ? "This label was removed. Copy any edits into a new label." : failure}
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
  {#if page === "catalog"}
    {#if ready && !loadError}
      {@render catalog()}
    {:else if !loadError}
      <p class="hint" role="status">Loading tags and topics…</p>
    {/if}
  {:else if page === "merge"}
    {#if confirming}
      {@render reviewMerge()}
    {:else}
      <div class="stack">
        {@render sourceList()}
        {@render destination()}
      </div>
    {/if}
  {:else}
    {#if queue && editing}
      <p class="hint queue-note">
        {#if !groups[queue.task].includes(editing)}
          This label no longer belongs in this review. Skip to continue.
        {:else if queue.task === "Missing descriptions"}
          Describe what belongs here, or skip this label to leave it unchanged.
        {:else}
          No active or archived memories use this label. Edit, delete or skip it.
        {/if}
      </p>
    {/if}
    {#key editingId}
      {@render editor()}
    {/key}
  {/if}

  {#snippet actions()}
    {#if page === "catalog"}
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
    {:else if confirming}
      <button type="button" class="secondary-button" onclick={back} disabled={busy}>Back</button>
      <button type="button" class="card-button" onclick={merge} disabled={!available || !canMerge}>
        {busy ? "Merging…" : `Merge ${filter}s`}
      </button>
    {:else}
      {#if editingId}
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
      <button type="button" class="secondary-button" onclick={back} disabled={busy}>
        {queue ? "Stop" : "Cancel"}
      </button>
      {#if queue}
        {const task = $derived(queue.task)}
        <button
          type="button"
          class="tool-button"
          disabled={busy}
          onclick={() => reviewLabels(task, upcoming)}
        >
          Skip
        </button>
      {/if}
      {#if page === "merge"}
        <button
          type="button"
          class="card-button"
          onclick={() => (confirming = true)}
          disabled={!available || !canMerge}
        >
          Review merge
        </button>
      {:else}
        <button type="submit" form={formId} class="card-button" disabled={!available}>
          {saveText}
        </button>
      {/if}
    {/if}
  {/snippet}
</ManagerDialog>

<style>
  .queues {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(15rem, 100%), 1fr));
    gap: 0.5rem;
  }
  .queue-note {
    padding-bottom: 1rem;
  }
  .kinds {
    display: flex;
    gap: 0.5rem;
  }

  h3.label {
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
