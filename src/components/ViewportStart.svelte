<script lang="ts">
  import { useSvelteFlow } from "@xyflow/svelte";
  import { onMount } from "svelte";

  interface Props {
    stored: { cx: number; cy: number; zoom: number } | null;
  }

  let { stored }: Props = $props();
  const { setCenter, fitView: fit, setViewport: restore } = useSvelteFlow();
  export { fit, restore };

  // Restore only an explicitly saved viewport; never reframe the board on reload.
  onMount(() => {
    if (stored) void setCenter(stored.cx, stored.cy, { zoom: stored.zoom });
  });
</script>
