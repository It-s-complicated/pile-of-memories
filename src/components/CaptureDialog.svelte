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

  // Some phone keyboards resize only the visual viewport, leaving a fixed
  // dialog's footer beneath the keyboard even with dynamic viewport units.
  function fitKeyboard(dialog: HTMLDialogElement) {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      dialog.style.setProperty("--visible-height", viewport.height + "px");
      dialog.style.setProperty("--visible-top", viewport.offsetTop + "px");
    };
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
    };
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
  class="memory-dialog capture"
  aria-labelledby="new-memory-title"
  oncancel={(event) => {
    event.preventDefault();
    cancelCapture();
  }}
  {@attach showModal}
  {@attach fitKeyboard}
>
  <form method="dialog" onsubmit={save}>
    <header>
      <h2 id="new-memory-title">{draft ? "Keep this idea" : "New memory"}</h2>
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
        autocapitalize="sentences"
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
  .capture form {
    grid-template-columns: minmax(0, 1fr);
  }

  .capture h2 {
    margin: 0;
  }

  [role="alert"] {
    margin: 0;
    color: var(--danger);
  }

  @media (max-width: 700px), (pointer: coarse), (max-height: 520px) {
    .capture {
      --space: var(--visible-height, 100dvh);
      width: min(100%, 34rem);
      max-width: 100%;
      max-height: calc(var(--space) - 0.75rem);
      inset: auto 0 max(0px, 100dvh - var(--space) - var(--visible-top, 0px));
      margin: 0 auto;
      border-radius: 4px 4px 0 0;
      overscroll-behavior: contain;
    }

    .capture form {
      gap: 0.75rem;
      padding: 1rem 1rem 0;
    }

    .capture h2 {
      font-size: 1.25rem;
    }

    .capture textarea {
      height: clamp(5rem, calc(var(--space) - 13rem), 15rem);
      resize: none;
    }

    .capture footer {
      margin-top: 0;
      padding-bottom: max(0.75rem, env(safe-area-inset-bottom));
    }

    .capture footer button {
      min-height: 3rem;
      flex: 1;
    }

    .capture .card-button {
      flex-grow: 2;
    }
  }
</style>
