<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { isHttpError } from "@sveltejs/kit";
  import { page } from "$app/state";
  import { cardKindLabels, type CaptureInput, type CardKind } from "../lib/card";
  import { getErrorMessage } from "../lib/errors";
  import { fitKeyboard, showModal } from "../lib/dialog";
  import type { IdeaDraft } from "../lib/exploration";
  import { trackExplorationEvent } from "../lib/exploration-analytics.remote";
  import { createDraftLifecycle } from "../lib/draft-lifecycle";
  import { getSharedMemoryBody } from "../lib/shared-memory";
  import { clearSharedMemoryUrl, openCapture } from "../lib/capture-navigation";

  let {
    oncreate,
    onclose,
    initialDraft,
    saving = $bindable(false),
  }: {
    saving?: boolean;
    oncreate: (input: Omit<CaptureInput, "position">) => Promise<void>;
    onclose: () => void;
    initialDraft?: IdeaDraft;
  } = $props();

  type Phase = { kind: "editing"; error?: string } | { kind: "saving" } | { kind: "closing" };

  const draft = untrack(() => initialDraft);
  let title = $state(draft?.title ?? "");
  let kind = $state<CardKind>(draft?.kind ?? "idea");
  let body = $state(
    draft?.body ??
      untrack(() => getSharedMemoryBody((page.shallow?.url ?? page.url).searchParams)) ??
      "",
  );
  let saveAsNew = $state(false);
  let phase = $state<Phase>({ kind: "editing" });
  const busy = $derived(phase.kind !== "editing");
  const canSave = $derived(
    !busy && !!body.trim() && body.length <= 8000 && (!draft || !!title.trim()),
  );
  const draftLifecycle = createDraftLifecycle(() => {
    if (!draft?.exploration) return;
    const { sessionId, runId, ideaIndex, sourceCardCount } = draft.exploration;
    void trackExplorationEvent({
      sessionId,
      runId,
      ideaIndex,
      selectedCardCount: sourceCardCount,
      event: "draft_cancelled",
    }).catch(() => {});
  });

  function setPhase(next: Phase): void {
    phase = next;
    saving = next.kind === "saving";
  }

  onMount(() => {
    void clearSharedMemoryUrl();
    return draftLifecycle.dismiss;
  });

  function focusCapture(textarea: HTMLTextAreaElement): void {
    queueMicrotask(() => textarea.focus());
  }

  function closeCapture(): void {
    if (busy || draftLifecycle.dismissed) return;
    // History traversal is asynchronous. A second Escape must not leave the board.
    setPhase({ kind: "closing" });
    onclose();
  }

  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!canSave) return;
    setPhase({ kind: "saving" });
    try {
      await draftLifecycle.save((id) =>
        oncreate({
          id,
          body,
          ...(draft
            ? { title, kind, sourceIds: draft.sourceIds, exploration: draft.exploration }
            : {}),
        }),
      );
    } catch (error) {
      // Back can change the URL while the request is pending. The board keeps this
      // editor mounted until the outcome is known so the original text survives.
      if (!draftLifecycle.dismissed) await openCapture().catch(() => {});
      if (isHttpError(error, 409) || isHttpError(error, 410)) {
        draftLifecycle.renewId();
        saveAsNew = true;
      }
      setPhase({
        kind: "editing",
        error: getErrorMessage(error, "Could not confirm the save. Please try again."),
      });
      return;
    }
    if (draftLifecycle.dismissed) {
      setPhase({ kind: "editing" });
      return;
    }
    setPhase({ kind: "closing" });
    onclose();
  }
</script>

<!-- Repeated Escape can produce a cancel event that preventDefault cannot stop. -->
<dialog
  class="memory-dialog capture"
  aria-labelledby="new-memory-title"
  closedby={busy ? "none" : "closerequest"}
  oncancel={(event) => {
    event.preventDefault();
    closeCapture();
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
        <select bind:value={kind} disabled={busy}>
          {#each Object.entries(cardKindLabels) as [value, label] (value)}
            <option {value}>{label}</option>
          {/each}
        </select>
      </label>
      <label class="memory-field">
        <span>Title</span>
        <input bind:value={title} maxlength="80" required disabled={busy} />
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
        disabled={busy}
        {@attach focusCapture}></textarea>
    </label>
    {#if body.length > 8000}
      <p role="alert">
        This text is {body.length} characters. Shorten it to 8,000 characters to save.
      </p>
    {/if}
    {#if phase.kind === "editing" && phase.error}<p role="alert">{phase.error}</p>{/if}
    <footer>
      <button type="button" class="secondary-button" disabled={busy} onclick={closeCapture}>
        Cancel
      </button>
      <button type="submit" class="card-button" disabled={!canSave}>
        {phase.kind === "saving" ? "Saving…" : saveAsNew ? "Save as new memory" : "Save"}
      </button>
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
