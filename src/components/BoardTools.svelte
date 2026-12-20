<script lang="ts">
  import { getBoardControls } from "../lib/board-controls.svelte.js";
  import { getAccountControls } from "../lib/account-controls.svelte.js";

  const board = getBoardControls();
  const account = getAccountControls();

  const popoverId = $props.id();
  let popover: HTMLDivElement | undefined;

  function closePopover(): void {
    popover?.hidePopover();
  }

  function select(action: () => void | Promise<void>): void {
    closePopover();
    void action();
  }
</script>

<button
  type="button"
  class="tool-button board-tools-trigger"
  popovertarget={popoverId}
  aria-label="Board tools"
  title="Board tools"
>
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="12" r="1.8" />
    <circle cx="12" cy="12" r="1.8" />
    <circle cx="19" cy="12" r="1.8" />
  </svg>
</button>

<div
  id={popoverId}
  class="control-panel board-tools-popover"
  popover="auto"
  role="group"
  aria-label="Board tools"
  bind:this={popover}
>
  <div class="board-tool-group">
    <button
      type="button"
      class="tool-button board-tool"
      onclick={() => select(board.openArchive)}
      disabled={!board.canOpenMemories}
    >
      <span>Archive</span>
      <span class="tool-state">{board.archivedCount}</span>
    </button>
    <button
      type="button"
      class="tool-button board-tool"
      onclick={() => select(board.openLabels)}
      disabled={!board.canEditBoard}
    >
      Tags & topics
    </button>
    <button
      type="button"
      class="tool-button board-tool"
      onclick={() => select(board.openThemes)}
      disabled={!board.canOpenMemories}
    >
      Living Themes
    </button>
  </div>
  {#if !board.listOpen}
    <div class="board-tool-group">
      <button
        type="button"
        class="tool-button board-tool"
        aria-pressed={!board.browseMode}
        title="Arrange: drag cards to move them. Turn off to browse and pan over cards."
        onclick={() => select(board.toggleBrowseMode)}
        disabled={!board.canEditBoard}
      >
        <span>Arrange mode</span>
        <span class="tool-state">{board.browseMode ? "Off" : "On"}</span>
      </button>
      <button
        type="button"
        class="tool-button board-tool"
        onclick={() => select(board.previewLayout)}
        disabled={!board.canReorganize}
      >
        Reorganize
      </button>
    </div>
  {/if}
  <div class="board-tool-group">
    <a
      class="tool-button board-tool"
      href="/export"
      download
      data-sveltekit-reload
      onclick={closePopover}
    >
      Export memories
    </a>
    <button
      type="button"
      class="tool-button board-tool"
      onclick={() => select(account.signOut)}
      disabled={account.signingOut}
    >
      {account.signingOut ? "Closing…" : "Sign out"}
    </button>
  </div>
</div>

<style>
  .board-tools-trigger {
    width: var(--control-size);
    flex-shrink: 0;
    padding: 0;
    anchor-name: --board-tools;
  }

  .board-tools-popover {
    position: fixed;
    inset: 4.5rem auto auto var(--edge);
    width: min(16rem, calc(100vw - 2rem));
    max-height: calc(100dvh - 5.5rem);
    overflow-y: auto;
    margin: 0;
    padding: 0.35rem;
  }

  @supports (position-area: bottom) {
    .board-tools-popover {
      position-anchor: --board-tools;
      position-area: bottom span-right;
      position-try-fallbacks: flip-inline, flip-block;
      inset: auto;
      margin-top: 0.4rem;
      justify-self: start;
    }
  }

  @media (max-height: 480px) {
    .board-tools-popover {
      position-area: none;
      inset: 0 auto 0 var(--edge);
      margin: auto;
      max-height: calc(100dvh - 1rem);
    }
  }

  .board-tool-group {
    display: grid;
  }

  .board-tool-group + .board-tool-group {
    margin-top: 0.35rem;
    border-top: 1px solid var(--hairline);
    padding-top: 0.35rem;
  }

  .board-tool {
    justify-content: space-between;
    min-height: 44px;
    text-align: left;
  }

  .tool-state {
    font-family: var(--font-label);
    font-size: 0.8rem;
    color: var(--muted);
  }
</style>
