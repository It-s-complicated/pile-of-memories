<script lang="ts">
  import type { Snippet } from "svelte";
  import { fitKeyboard, showModal } from "#lib/dialog.js";

  let {
    section,
    title,
    busy,
    oncancel,
    done = false,
    wide = false,
    steps,
    step = 0,
    failure = "",
    message = "",
    children,
    actions,
  }: {
    section: string;
    title: string;
    busy: boolean;
    oncancel: () => void;
    done?: boolean;
    wide?: boolean;
    steps?: string[];
    step?: number;
    failure?: string;
    message?: string;
    children: Snippet;
    actions: Snippet;
  } = $props();

  const headingId = $props.id();
  let content: HTMLDivElement;

  // Some phone keyboards resize the panel after the browser has already focused the field.
  function revealFocus() {
    const active = document.activeElement;
    if (active && content?.contains(active)) active.scrollIntoView({ block: "nearest" });
  }

  function startPage(heading: HTMLElement) {
    if (content) content.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }
</script>

<dialog
  class={["memory-dialog", "manager", { wide }]}
  aria-labelledby={headingId}
  closedby={busy ? "none" : "closerequest"}
  oncancel={(event) => {
    event.preventDefault();
    if (!busy) oncancel();
  }}
  {@attach showModal}
  {@attach fitKeyboard}
>
  <header class="heading">
    <div>
      <p>{section}</p>
      {#key title}
        <h2 tabindex="-1" id={headingId} {@attach startPage}>{title}</h2>
      {/key}
    </div>
    {#if done}
      <button type="button" class="secondary-button" disabled={busy} onclick={oncancel}>
        Done
      </button>
    {/if}
  </header>
  <div class="content" bind:this={content} bind:clientHeight={null, revealFocus}>
    {#if steps}
      <ol aria-label="Progress">
        {#each steps as name, index (name)}
          <li
            aria-current={step === index ? "step" : undefined}
            class={["label", { complete: index < step }]}
          >
            {index + 1} · {name}
          </li>
        {/each}
      </ol>
    {/if}
    {@render children()}
  </div>
  <footer>
    {#if failure}
      <p role="alert">{failure}</p>
    {:else if message}
      <p role="status">{message}</p>
    {/if}
    {@render actions()}
  </footer>
</dialog>

<style>
  .manager {
    --pad: 1.25rem;
    -webkit-tap-highlight-color: color-mix(in oklch, var(--theme-ink) 15%, transparent);
    width: min(42rem, calc(100vw - 2rem));
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .manager.wide {
    width: min(64rem, calc(100vw - 2rem));
  }

  .manager[open] {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
  }

  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: var(--pad);
    border-bottom: 1px solid var(--hairline);
  }

  .heading h2 {
    font-size: 1.25rem;
    line-height: 1.2;
    outline: none;
  }

  .content {
    min-width: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: var(--pad);
    font-size: 0.94rem;
    line-height: 1.5;
  }

  .content :global(:is(input, select, textarea)) {
    scroll-margin-block: 0.6rem;
  }

  ol {
    display: flex;
    gap: 0.4rem;
    margin: 0 0 1.25rem;
    list-style: none;
    padding: 0;
  }
  li {
    flex: 1;
    border-top: 3px solid var(--hairline);
    padding-top: 0.45rem;
    letter-spacing: 0.04em;
  }
  li.complete {
    border-color: var(--control-border);
  }
  li[aria-current] {
    color: var(--ink-strong);
    border-color: var(--theme-ink);
    font-weight: 700;
  }

  .content :global(.stack) {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
    align-content: start;
    margin: 0;
    padding: 0;
  }

  .content :global(.hint) {
    color: var(--muted);
    font-size: 0.88rem;
    line-height: 1.5;
    margin: 0;
  }

  .content :global(.choices) {
    max-height: 32dvh;
    overflow: auto;
    padding-inline: 0.3rem;
  }

  .content :global(.choice) {
    display: flex;
    gap: 0.65rem;
    align-items: center;
    min-height: var(--control-size);
    cursor: pointer;
  }

  .content :global(.choice input) {
    margin: 0;
    flex: none;
    width: 1.1rem;
    height: 1.1rem;
  }

  .content :global(.choice:has(:disabled)) {
    opacity: 0.6;
    cursor: default;
  }

  .manager footer {
    position: static;
    margin: 0;
    padding: 0.85rem var(--pad) max(0.85rem, env(safe-area-inset-bottom));
    align-items: center;
    max-height: 36dvh;
    overflow: auto;
  }

  footer p {
    flex-basis: 100%;
    margin: 0;
    font-size: 0.9rem;
    line-height: 1.4;
    color: var(--ink-strong);
  }

  footer [role="alert"] {
    color: var(--danger);
  }

  @media (max-width: 700px), (pointer: coarse), (max-height: 520px) {
    .manager {
      --pad: 1rem;
      --space: var(--visible-height, 100dvh);
      inset: auto 0 max(0px, 100dvh - var(--space) - var(--visible-top, 0px));
      margin: 0 auto;
      width: min(100%, 42rem);
      max-width: 100%;
      max-height: calc(var(--space) - 0.75rem);
      border-radius: 4px 4px 0 0;
    }

    .manager.wide {
      width: min(100%, 64rem);
    }

    .manager footer {
      max-height: calc(var(--space) * 0.4);
    }
  }

  @media (max-width: 400px) {
    .manager footer :global(button) {
      padding-inline: 0.6rem;
    }
  }
</style>
