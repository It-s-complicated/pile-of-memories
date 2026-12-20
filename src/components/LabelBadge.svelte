<script lang="ts">
  import type { LabelKind } from "#lib/labels.js";
  import { getPrimaryTagAccent, getTopicTagColor } from "#lib/scene.js";

  let { kind, name }: { kind: LabelKind; name: string } = $props();
</script>

<span
  class={["tag", { primary: kind === "tag" }]}
  style:--accent={kind === "tag" ? getPrimaryTagAccent(name) : getTopicTagColor(name)}
>
  {name}
</span>

<style>
  .tag {
    display: inline-block;
    justify-self: start;
    overflow-wrap: anywhere;
    border: 1px solid color-mix(in oklch, var(--accent) 55%, var(--paper));
    border-radius: 2px;
    padding: 0.3rem 0.45rem;
    color: var(--accent);
    font: 0.78rem var(--font-label);
    text-transform: uppercase;
  }

  .primary {
    color: var(--paper);
    background: var(--accent);
    border-color: transparent;
  }
</style>
