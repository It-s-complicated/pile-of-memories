<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    disabled,
    ondelete,
    children,
  }: {
    disabled: boolean;
    ondelete: () => Promise<void>;
    children: Snippet;
  } = $props();

  const id = $props.id();
</script>

<button type="button" class="danger-button" popovertarget={id} {disabled}>Delete</button>
<div {id} popover="auto" class="control-panel" role="group" aria-label="Confirm deletion">
  <p>{@render children()}</p>
  <div class="actions">
    <button type="button" class="secondary-button" popovertarget={id} popovertargetaction="hide">
      Back
    </button>
    <button
      type="button"
      class="danger-button"
      popovertarget={id}
      popovertargetaction="hide"
      {disabled}
      onclick={ondelete}
    >
      Delete permanently
    </button>
  </div>
</div>

<style>
  .control-panel {
    width: min(25rem, calc(100vw - 2rem));
    max-height: calc(100dvh - 2rem);
    padding: 1rem;
    box-shadow: var(--shadow-dialog);
  }
  .control-panel::backdrop {
    background: color-mix(in oklch, var(--text) 20%, transparent);
  }
  p {
    margin: 0 0 1rem;
    font-size: 0.94rem;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.5rem;
  }
</style>
