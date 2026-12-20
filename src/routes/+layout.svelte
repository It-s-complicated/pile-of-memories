<script lang="ts">
  import type { LayoutProps } from "./$types";
  import "@fontsource-variable/archivo";
  import "@fontsource/cutive-mono";
  import "../styles.css";

  let { children }: LayoutProps = $props();
</script>

{@render children()}
