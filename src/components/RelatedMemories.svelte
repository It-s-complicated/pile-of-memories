<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { getErrorMessage } from "#lib/errors.js";
  import { getLiveCards } from "#lib/cards.remote.js";
  import { getRelatedMemories, saveRelationship } from "#lib/relationships.remote.js";

  let { seedId, onleave }: { seedId: string; onleave?: () => void } = $props();
  const cards = getLiveCards();
  let active = $derived(
    new Map(cards.current?.filter((card) => !card.archived).map((card) => [card.id, card])),
  );
  let related = $derived(getRelatedMemories(seedId));
  let saving = $derived(saveRelationship.pending > 0);
  let message = $state("");
  let picking = $state(false);
  let selection = $state("");
  let heading: HTMLHeadingElement;

  let choices = $derived.by(() => {
    const result = related.current;
    if (!result) return [];
    const excluded = new Set([
      seedId,
      ...result.owned.map(({ id }) => id),
      ...result.suggestedIds,
      ...result.rejectedIds,
    ]);
    return [...active.values()]
      .filter(({ id }) => !excluded.has(id))
      .sort((a, b) => a.title.localeCompare(b.title));
  });

  function refresh() {
    // Query errors are rendered below, including failed retries.
    void related.refresh().catch(() => {});
  }

  // Revalidate cached results on entry, live card edits and completion of an owner decision.
  $effect(() => {
    if (active.has(seedId) && !saving) refresh();
  });

  type Decision = Parameters<typeof saveRelationship>[0]["decision"];

  async function decide(targetId: string, decision: Decision, undo = false) {
    message = "";
    heading.focus();
    try {
      await saveRelationship({ seedId, targetId, decision, undo });
      picking = false;
      selection = "";
    } catch (caught) {
      message = getErrorMessage(caught, "Could not save this decision. Please try again.");
    }
  }

  async function open(id: string) {
    const url = new URL((page.shallow?.url ?? page.url).href);
    url.searchParams.set("memory", id);
    await goto(url, { shallow: true, state: page.state });
    onleave?.();
  }
</script>

{#snippet row(id: string, kind: Decision | "suggested")}
  {@const card = active.get(id)}
  {#if card}
    <div class="row">
      <button type="button" class="title" onclick={() => void open(id)}>{card.title}</button>
      {#if kind === "suggested"}
        <button
          type="button"
          class="secondary-button"
          aria-label={`Confirm ${card.title}`}
          onclick={() => void decide(id, "confirmed")}
        >
          Confirm
        </button>
        <button
          type="button"
          class="secondary-button"
          aria-label={`Reject ${card.title}`}
          onclick={() => void decide(id, "rejected")}
        >
          Reject
        </button>
      {:else}
        {#if kind !== "rejected"}<span class="label">
            {kind === "manual" ? "Linked" : "Confirmed"}
          </span>{/if}
        <button
          type="button"
          class="secondary-button"
          aria-label={`Undo ${kind === "rejected" ? "rejection" : "link"} for ${card.title}`}
          onclick={() => void decide(id, kind, true)}
        >
          Undo
        </button>
      {/if}
    </div>
  {/if}
{/snippet}

<section aria-label="Related memories">
  <div class="row">
    <h3 bind:this={heading} tabindex="-1">Related memories</h3>
    {#if active.has(seedId)}
      <button
        type="button"
        class="secondary-button"
        disabled={saving}
        aria-disabled={related.loading}
        onclick={() => {
          if (related.loading) return;
          message = "";
          refresh();
        }}
      >
        Refresh
      </button>
    {/if}
  </div>
  {#if message}<p role="alert">{message}</p>{/if}
  {#if cards.error}
    <p role="status">Related memories are temporarily unavailable.</p>
  {:else if cards.ready && !active.has(seedId)}
    <p role="status">Related memories unavailable. Check that this memory is still active.</p>
  {:else if saving}
    <p role="status">Saving…</p>
  {:else if !cards.ready || (!related.current && !related.error)}
    <p role="status">Loading related memories…</p>
  {:else if !related.current}
    <p role="alert">Could not load related memories. Try refreshing.</p>
  {:else}
    {@const { owned, suggestedIds, rejectedIds } = related.current}
    {#if related.error}<p role="alert">
        Could not refresh. These relationships may be out of date.
      </p>{/if}
    {#each owned as { id, decision } (id)}
      {@render row(id, decision)}
    {/each}
    {#if suggestedIds.length}
      <h4 class="label">Suggested</h4>
      {#each suggestedIds as id (id)}
        {@render row(id, "suggested")}
      {/each}
    {:else if !owned.length}
      <p>No related memories yet.</p>
    {/if}
    <details bind:open={picking}>
      <summary>Link a memory</summary>
      {#if picking}
        {#if choices.length}
          <div class="row">
            <label class="memory-field">
              <span>Active memory</span>
              <select bind:value={selection}>
                <option value="">Choose a memory</option>
                {#each choices as card (card.id)}
                  <option value={card.id}>{card.title} — {card.body.slice(0, 60)}</option>
                {/each}
              </select>
            </label>
            <button
              type="button"
              class="secondary-button"
              disabled={!choices.some(({ id }) => id === selection)}
              onclick={() => void decide(selection, "manual")}
            >
              Link
            </button>
          </div>
        {:else}
          <p>No other memories available to link.</p>
        {/if}
      {/if}
    </details>
    {#if rejectedIds.length}
      <details>
        <summary>Rejected ({rejectedIds.length})</summary>
        {#each rejectedIds as id (id)}
          {@render row(id, "rejected")}
        {/each}
      </details>
    {/if}
  {/if}
</section>

<style>
  section {
    min-width: 0;
    border-top: 1px solid var(--hairline);
    padding-top: 0.75rem;
    font-size: 0.875rem;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding-block: 0.3rem;
  }

  h3,
  .title,
  label {
    flex: 1 1 9rem;
    min-width: 0;
    margin: 0;
  }

  h4,
  p {
    margin: 0.6rem 0;
  }

  select {
    min-width: 0;
  }

  .title,
  summary {
    padding: 0.5rem 0;
    border: 0;
    text-align: left;
    background: transparent;
    color: var(--theme-ink);
    cursor: pointer;
    overflow-wrap: anywhere;
  }

  .title {
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }

  .secondary-button {
    padding: 0.4rem 0.6rem;
  }

  [role="alert"] {
    color: var(--danger);
  }
</style>
