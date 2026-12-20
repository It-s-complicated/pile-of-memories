<script lang="ts">
  let { message, role = "status", onreconnect, ondismiss }: {
    message: string;
    role?: "status" | "alert";
    onreconnect?: () => void;
    ondismiss?: () => void;
  } = $props();
</script>

<p class="status-pill" {role}>
  {message}
  {#if onreconnect}
    <button type="button" class="tool-button" onclick={onreconnect}>Reconnect</button>
  {:else if ondismiss}
    <button type="button" class="tool-button" onclick={ondismiss}>Dismiss</button>
  {/if}
</p>

<style>
  .status-pill {
    position: absolute;
    z-index: 7;
    bottom: 5.5rem;
    left: 50%;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    box-sizing: border-box;
    width: max-content;
    max-width: min(32rem, calc(100% - 2rem));
    margin: 0;
    border: 1px solid var(--hairline);
    border-radius: 3px;
    padding: 0.4rem 0.7rem;
    font-size: 0.9rem;
    overflow-wrap: anywhere;
    line-height: 1.5;
    color: var(--text);
    background: var(--paper);
    box-shadow: var(--shadow-slip);
    transform: translateX(-50%);
  }

  :global(.split) .status-pill {
    left: calc((100% - var(--catalog-width)) / 2);
    max-width: min(32rem, calc(100% - var(--catalog-width) - 2rem));
  }

  .status-pill[role="alert"] {
    border-color: color-mix(in oklch, var(--danger) 45%, var(--paper));
    color: var(--danger);
  }

  @media (max-width: 900px) {
    .status-pill {
      bottom: 8.5rem;
    }
  }

  @media (max-height: 480px) {
    .status-pill {
      top: 50%;
      bottom: auto;
      transform: translate(-50%, -50%);
    }
  }

  .status-pill:not(:has(button)) {
    pointer-events: none;
  }
</style>
