<script lang="ts">
  import type { Theme } from "#lib/themes.js";
  import { editTheme } from "#lib/themes.remote.js";
  import { getErrorMessage } from "#lib/errors.js";

  let {
    cardId,
    themes,
    onopen,
  }: { cardId: string; themes: Theme[]; onopen: (id: string) => void } = $props();
  let choices = $derived(themes.filter((t) => !t.cardIds.includes(cardId)));
  let message = $state("");
  async function change(theme: Theme, include: boolean) {
    message = "";
    try {
      await editTheme({
        action: "membership",
        id: theme.id,
        updatedAt: theme.updatedAt,
        cardId,
        include,
      });
    } catch (error) {
      message = getErrorMessage(error);
    }
  }
</script>

<section aria-label="Living Themes">
  <h3 class="label">Living Themes</h3>
  {#each themes.filter((t) => t.cardIds.includes(cardId)) as theme (theme.id)}
    <div>
      <button type="button" class="title" onclick={() => onopen(theme.id)}>{theme.title}</button>
      <button
        type="button"
        class="secondary-button"
        aria-label={`Remove from ${theme.title}`}
        disabled={!!editTheme.pending}
        onclick={() => void change(theme, false)}
      >
        Remove
      </button>
    </div>
  {/each}
  {#if choices.length}
    <label class="memory-field">
      <select
        aria-label="Add to Living Theme"
        disabled={!!editTheme.pending}
        onchange={(e) => {
          const theme = choices.find((t) => t.id === e.currentTarget.value);
          e.currentTarget.value = "";
          if (theme) void change(theme, true);
        }}
      >
        <option value="">Add to theme…</option>
        {#each choices as theme (theme.id)}<option value={theme.id}>{theme.title}</option>{/each}
      </select>
    </label>
  {:else if !themes.length}
    <small>Create a theme in Board tools to link this memory.</small>
  {/if}
  {#if message}<p role="alert">{message}</p>{/if}
</section>

<style>
  section {
    border-top: 1px solid var(--hairline);
    display: grid;
    gap: 0.55rem;
    padding-top: 1rem;
    min-width: 0;
  }
  h3 {
    margin: 0;
  }
  div {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .title {
    background: none;
    border: 0;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
    text-decoration: underline;
    color: var(--theme-ink);
    padding: 0;
  }
  small {
    color: var(--muted);
  }
</style>
