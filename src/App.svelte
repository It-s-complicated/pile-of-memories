<script lang="ts">
  import {
    Background,
    BackgroundVariant,
    Controls,
    SvelteFlow,
    type NodeTypes,
  } from "@xyflow/svelte";
  import { onMount, untrack } from "svelte";
  import "@xyflow/svelte/dist/style.css";
  import { createBoardControls, MIN_ZOOM } from "./lib/board-controls.svelte.js";
  import ClusterLabels from "./components/ClusterLabels.svelte";
  import ClickableMiniMap from "./components/ClickableMiniMap.svelte";
  import MemoryList from "./components/MemoryList.svelte";
  import ViewportStart from "./components/ViewportStart.svelte";
  import MemoryNodeComponent from "./components/MemoryNode.svelte";
  import MiniMapMemoryNode from "./components/MiniMapMemoryNode.svelte";
  import CaptureDialog from "./components/CaptureDialog.svelte";
  import ThemesDialog from "./components/ThemesDialog.svelte";
  import LabelsDialog from "./components/LabelsDialog.svelte";
  import BoardNavigation from "./components/BoardNavigation.svelte";
  import CaptureButton from "./components/CaptureButton.svelte";
  import LayoutReview from "./components/LayoutReview.svelte";
  import BoardNotice from "./components/BoardNotice.svelte";
  import ArchiveDialog from "./components/ArchiveDialog.svelte";
  import ExploreDialog from "./components/ExploreDialog.svelte";
  import LinkedMemoryReader from "./components/LinkedMemoryReader.svelte";

  let { userId }: { userId: string } = $props();
  // The page keys this component by user, giving each account its own board model.
  const board = createBoardControls(untrack(() => userId));
  const nodeTypes = { memory: MemoryNodeComponent } satisfies NodeTypes;
  onMount(board.mount);
  // Reclaim live streams that SvelteKit ended cleanly, for example after a server restart.
  $effect(() => board.keepLiveUpdatesFlowing());
  $effect(() => board.revealCapture());

  export async function clearCache(): Promise<void> {
    await board.clearCache();
  }
</script>

<main
  class={["canvas", { list: board.listOpen && !board.splitList, split: board.splitList }]}
  aria-label={board.splitList ? "Memory board and list" : board.listOpen ? "Memory list" : "Memory board"}
  {@attach board.syncCards}
>
  {#if !board.previewingLayout}
    <BoardNavigation />
    <CaptureButton onclick={board.openCapture} />
  {:else}
    <LayoutReview />
  {/if}

  <div
    class="board-surface"
    inert={board.listOpen && !board.splitList}
    bind:clientWidth={board.canvasWidth}
    bind:clientHeight={board.canvasHeight}
  >
    <SvelteFlow
      bind:nodes={board.nodes}
      bind:viewport={board.viewport}
      {nodeTypes}
      minZoom={MIN_ZOOM}
      maxZoom={1.5}
      nodesDraggable={board.boardReady && !board.browseMode && !board.previewingLayout}
      elementsSelectable={!board.browseMode && !board.previewingLayout}
      panOnDrag={true}
      deleteKey={[]}
      onnodedragstart={() => (board.dragging = true)}
      onnodedragstop={board.saveMovedCards}
      onmovestart={() => (board.moving = true)}
      onmoveend={board.saveViewport}
    >
      {#if board.boardReady}
        <ViewportStart bind:this={board.viewportController} stored={board.storedViewport} />
      {/if}
      {#if !board.filters.count || board.previewingLayout}
        <ClusterLabels nodes={board.nodes} />
      {/if}
      <Background variant={BackgroundVariant.Lines} gap={56} patternColor="var(--hairline)" />
      <Controls position="top-right" showLock={false} fitViewOptions={{ maxZoom: 1 }} />
      <ClickableMiniMap
        position="bottom-left"
        nodeComponent={MiniMapMemoryNode}
        bgColor="var(--paper)"
        width={220}
        height={160}
      />
    </SvelteFlow>
  </div>

  {#if board.listOpen}
    <div class="list-surface">
      <MemoryList />
    </div>
  {/if}

  {#if board.persistenceError}
    <BoardNotice message={board.persistenceError} role="alert" />
  {:else if board.memorySaved && !board.previewingLayout && !board.explorationSeedId}
    <BoardNotice message={board.filters.count ? "Memory saved. Filters still apply." : "Memory saved"} />
  {:else if board.layoutStale && !board.savingLayout}
    <BoardNotice message="Board changed. Cancel and reorganize again." />
  {:else if board.reorganizeStatus}
    <BoardNotice message={board.reorganizeStatus} />
  {:else if board.cardsQuery.error && !board.boardReady}
    <BoardNotice message="Database unavailable" role="alert" />
  {:else if !board.boardReady}
    <BoardNotice message="Loading board…" />
  {:else if board.labelsQuery.error}
    <BoardNotice
      message="Tags and topics unavailable."
      role="alert"
      onreconnect={board.reconnectLabels}
    />
  {:else if board.themesQuery.error}
    <BoardNotice message="Living Themes unavailable." role="alert" onreconnect={board.reconnect} />
  {:else if board.cacheWarning}
    <BoardNotice message={board.cacheWarning} ondismiss={() => (board.cacheWarning = "")} />
  {:else if !board.reconnecting && (!board.cardsQuery.connected || !board.labelsQuery.connected || !board.themesQuery.connected)}
    <BoardNotice message="Live updates paused." onreconnect={board.reconnect} />
  {/if}

  {#if board.boardReady && !board.listOpen && board.nodes.length === 0}
    <div class="empty-hint">
      <span class="label">The drawer is empty</span>
      <span class="label">Catalog your first memory with the + button</span>
    </div>
  {/if}
</main>

{#if board.captureOpen || board.captureSaving}
  <CaptureDialog
    bind:saving={board.captureSaving}
    initialDraft={board.captureDraft}
    oncreate={board.addMemory}
    onclose={board.closeCapture}
  />
{/if}

{#if board.explorationSeedId}
  <ExploreDialog
    active={!board.captureOpen && !board.captureSaving && !board.previewingLayout}
    seedId={board.explorationSeedId}
    cards={board.activeCards}
    onclose={board.closeExploration}
    onsave={board.captureIdea}
    memorySaved={board.memorySaved}
  />
{/if}

{#if board.themesOpen}
  <ThemesDialog
    cards={board.activeCards}
    themes={board.themes}
    ready={board.themesQuery.ready}
    loadError={!!board.themesQuery.error}
    bind:selectedId={board.themeId}
    onhighlight={board.highlight}
    onclose={() => (board.themesOpen = false)}
  />
{/if}

{#if board.labelsOpen}
  <LabelsDialog
    labels={board.vocabulary}
    ready={board.labelsReady}
    loadError={!!board.labelsQuery.error}
    connected={board.labelsQuery.connected}
    onreconnect={board.reconnectLabels}
    onclose={board.closeLabels}
  />
{/if}

{#if board.archiveOpen}
  <ArchiveDialog
    cards={board.archivedCards}
    busy={board.archiveBusy}
    error={board.archiveError}
    onrestore={board.restoreArchived}
    ondelete={board.deleteArchived}
    onclose={board.closeArchive}
  />
{/if}

<LinkedMemoryReader
  cards={[...board.activeCards, ...board.archivedCards]}
  ready={board.cardsQuery.ready}
  loadError={!!board.cardsQuery.error}
  canExplore={board.canOpenMemories}
  ontheme={board.openThemes}
  themes={board.activeThemes}
  onexplore={board.openExploration}
/>

<style>
  .canvas {
    position: relative;
    height: 100dvh;
    overflow: clip;
  }

  /* The drawer's inner edge: a fixed hairline frame around the sheet. */
  .canvas::after {
    position: absolute;
    z-index: 4;
    inset: 0.6rem;
    border: 1px solid color-mix(in oklch, var(--theme-ink) 42%, var(--sheet));
    border-radius: 4px;
    pointer-events: none;
    content: "";
  }

  .board-surface {
    position: absolute;
    inset: 0;
  }

  .board-surface[inert] {
    opacity: 0;
  }

  .canvas.split {
    --catalog-width: clamp(24rem, 34vw, 34rem);
  }

  .split .board-surface {
    right: var(--catalog-width);
  }

  .split .list-surface {
    position: absolute;
    inset: var(--edge) var(--edge) var(--edge) auto;
    width: calc(var(--catalog-width) - var(--edge));
    box-shadow: var(--shadow-slip);
    border-radius: 4px;
    overflow: hidden;
  }

  .split :global(.capture-cluster) {
    right: calc(var(--catalog-width) + 1.25rem);
  }

  .canvas.list {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    background: var(--paper);
    padding-top: var(--edge);
    box-sizing: border-box;
  }

  .list-surface {
    min-height: 0;
  }

  @media (max-width: 700px) {
    .canvas.list {
      padding-top: 0;
    }

    .canvas.list::after {
      display: none;
    }
  }

  .empty-hint {
    position: absolute;
    display: grid;
    gap: 0.4rem;
    z-index: 5;
    top: 50%;
    left: 50%;
    margin: 0;
    pointer-events: none;
    text-align: center;
    transform: translate(-50%, -50%);
  }
</style>
