<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { isHttpError } from "@sveltejs/kit";
  import { page } from "$app/state";
  import { cardKindLabels, type CaptureInput, type CardKind } from "../lib/card";
  import { getErrorMessage } from "../lib/errors";
  import { showModal } from "../lib/dialog";
  import type { IdeaDraft } from "../lib/exploration";
  import { trackExplorationEvent } from "../lib/exploration-analytics.remote";
  import { createDraftLifecycle } from "../lib/draft-lifecycle";
  import { getSharedMemoryBody } from "../lib/shared-memory";
  import { clearSharedMemoryUrl, openCapture } from "../lib/capture-navigation";

  let { oncreate, onclose, initialDraft, saving = $bindable(false) }: {
    saving?: boolean;
    oncreate: (input: Omit<CaptureInput, "position">) => Promise<void>;
    onclose: () => void;
    initialDraft?: IdeaDraft;
  } = $props();

  const draft = untrack(() => initialDraft);
  let title = $state(draft?.title ?? "");
  let kind = $state<CardKind>(draft?.kind ?? "idea");
  let body = $state(
    draft?.body ?? untrack(() => getSharedMemoryBody((page.shallow?.url ?? page.url).searchParams)) ?? "",
  );
  let saveAsNew = $state(false);
  let saved = $state(false);
  let persistenceError = $state("");
  const canSave = $derived(!saving && !saved && !!body.trim() && body.length <= 8000 && (!draft || !!title.trim()));
  const draftLifecycle = createDraftLifecycle(() => {
    if (!draft?.exploration) return;
    const { sessionId, runId, ideaIndex, sourceCardCount } = draft.exploration;
    void trackExplorationEvent({ sessionId, runId, ideaIndex, selectedCardCount: sourceCardCount, event: "draft_cancelled" }).catch(() => {});
  });

  onMount(() => {
    void clearSharedMemoryUrl();
    return draftLifecycle.dismiss;
  });

  function focusCapture(textarea: HTMLTextAreaElement): void {
    queueMicrotask(() => textarea.focus());
  }

  function cancelCapture(): void {
    if (!saving) onclose();
  }

  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!canSave) return;
    saving = true;
    persistenceError = "";
    try {
      await draftLifecycle.save((id) => oncreate({
        id,
        body,
        ...(draft ? { title, kind, sourceIds: draft.sourceIds, exploration: draft.exploration } : {}),
      }));
      // Keep Save disabled until history has actually closed the editor.
      saved = true;
      if (!draftLifecycle.dismissed) onclose();
      saving = false;
    } catch (error) {
      // Back can change the URL while the request is pending. The board keeps this
      // editor mounted until the outcome is known so the original text survives.
      if (!draftLifecycle.dismissed) await openCapture().catch(() => {});
      if (isHttpError(error, 409) || isHttpError(error, 410)) {
        draftLifecycle.renewId();
        saveAsNew = true;
      }
      persistenceError = getErrorMessage(error, "Could not confirm the save. Please try again.");
      saving = false;
    }
  }
</script>

<dialog
  class="memory-dialog"
  aria-labelledby="new-memory-title"
  oncancel={(event) => {
    event.preventDefault();
    cancelCapture();
  }}
  {@attach showModal}
>
  <form method="dialog" onsubmit={save}>
    <header>
      <p>Capture</p>
      <h2 id="new-memory-title">{draft ? "Keep this idea" : "New Memory"}</h2>
    </header>
    {#if draft}
      <label class="memory-field">
        <span>Card type</span>
        <select bind:value={kind} disabled={saving}>
          {#each Object.entries(cardKindLabels) as [value, label] (value)}
            <option {value}>{label}</option>
          {/each}
        </select>
      </label>
      <label class="memory-field">
        <span>Title</span>
        <input bind:value={title} maxlength="80" required disabled={saving} />
      </label>
    {/if}
    <label class="memory-field">
      <span>{draft ? "Memory" : "What do you want to remember?"}</span>
      <textarea
        bind:value={body}
        rows="12"
        maxlength="8000"
        required
        disabled={saving}
        {@attach focusCapture}
      ></textarea>
    </label>
    {#if body.length > 8000}
      <p role="alert">This text is {body.length} characters. Shorten it to 8,000 characters to save.</p>
    {/if}
    {#if persistenceError}<p role="alert">{persistenceError}</p>{/if}
    <footer>
      <button type="button" class="secondary-button" disabled={saving} onclick={cancelCapture}>Cancel</button>
      <button type="submit" class="card-button" disabled={!canSave}>{saving ? "Saving…" : saveAsNew ? "Save as new memory" : "Save"}</button>
    </footer>
  </form>
</dialog>

<style>
  [role="alert"] {
    margin: 0;
    color: var(--danger);
  }
</style>
