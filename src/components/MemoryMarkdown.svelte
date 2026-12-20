<script lang="ts">
  import type { Token, Tokens } from "marked";
  import { isHttpUrl, type ParsedMarkdown } from "#lib/markdown.js";

  let { parsed }: { parsed: ParsedMarkdown } = $props();

  function isSafeHref(href: string): boolean {
    if (isHttpUrl(href) || href.startsWith("mailto:")) return true;
    return (
      (href.startsWith("/") && !href.startsWith("//")) ||
      href.startsWith("?") ||
      href.startsWith("#")
    );
  }
</script>

{#snippet renderListItems(items: Tokens.ListItem[])}
  {#each items as item}
    <li>
      {#if item.task}<input
          type="checkbox"
          checked={item.checked}
          disabled
          aria-label={item.checked ? "Completed" : "Not completed"}
        />{" "}{/if}{@render renderTokens(item.tokens)}
    </li>
  {/each}
{/snippet}

{#snippet renderTokens(tokens: Token[])}
  {#each tokens as token}
    {#if token.type === "heading"}
      <h3>{@render renderTokens(token.tokens ?? [])}</h3>
    {:else if token.type === "paragraph"}
      <p>{@render renderTokens(token.tokens ?? [])}</p>
    {:else if token.type === "blockquote"}
      <blockquote>{@render renderTokens(token.tokens ?? [])}</blockquote>
    {:else if token.type === "code"}
      <pre><code>{token.text}</code></pre>
    {:else if token.type === "list"}
      {#if token.ordered}
        <ol start={typeof token.start === "number" && token.start !== 1 ? token.start : undefined}>
          {@render renderListItems(token.items)}
        </ol>
      {:else}
        <ul>
          {@render renderListItems(token.items)}
        </ul>
      {/if}
    {:else if token.type === "hr"}
      <hr />
    {:else if token.type === "link"}
      {#if isSafeHref(token.href)}
        <a
          href={token.href}
          title={token.title ?? undefined}
          target={isHttpUrl(token.href) ? "_blank" : undefined}
          rel={isHttpUrl(token.href) ? "noopener noreferrer" : undefined}
        >
          {@render renderTokens(token.tokens ?? [])}
        </a>
      {:else}
        {@render renderTokens(token.tokens ?? [])}
      {/if}
    {:else if token.type === "em"}
      <em>{@render renderTokens(token.tokens ?? [])}</em>
    {:else if token.type === "strong"}
      <strong>{@render renderTokens(token.tokens ?? [])}</strong>
    {:else if token.type === "del"}
      <del>{@render renderTokens(token.tokens ?? [])}</del>
    {:else if token.type === "codespan"}
      <code>{token.text}</code>
    {:else if token.type === "br"}
      <br />
    {:else if token.type === "escape"}
      {token.text}
    {:else if token.type === "text"}
      {#if token.tokens}
        {@render renderTokens(token.tokens)}
      {:else}
        {token.text}
      {/if}
    {:else if token.type === "space" || token.type === "def" || token.type === "checkbox"}
      <!-- omitted -->
    {:else}
      {token.raw}
    {/if}
  {/each}
{/snippet}

{@render renderTokens(parsed.tokens)}
