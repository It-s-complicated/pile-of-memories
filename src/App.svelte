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
  class={["canvas", { list: board.listOpen }]}
  aria-label={board.listOpen ? "Memory list" : "Memory board"}
  {@attach board.syncCards}
  bind:clientWidth={board.canvasWidth}
  bind:clientHeight={board.canvasHeight}
>
  {#if !board.previewingLayout}
    <BoardNavigation />
  {:else}
    <LayoutReview />
  {/if}

  <div class="board-surface" inert={board.listOpen}>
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
    <BoardNotice
      message={board.filters.count ? "Memory saved. Filters still apply." : "Memory saved"}
    />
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
    cards={board.cardsQuery.current?.filter((card) => !card.archived) ?? board.activeCards}
    themes={board.themes}
    ready={board.themesQuery.ready}
    cardsReady={board.cardsQuery.ready && !board.cardsQuery.error}
    loadError={!!board.themesQuery.error}
    bind:selectedId={board.themeId}
    onhighlight={board.highlight}
    onclose={() => (board.themesOpen = false)}
  />
{/if}

{#if board.labelsOpen}
  <LabelsDialog
    labels={board.vocabulary}
    cards={board.cardsQuery.connected ? board.cardsQuery.current : undefined}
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
    --dock-inset: max(2rem, env(safe-area-inset-bottom));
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

  .canvas.list {
    display: flex;
    flex-direction: column;
    padding: var(--edge) var(--edge) 0;
    box-sizing: border-box;
    background: var(--paper);
  }

  .list-surface {
    flex: 1;
    min-height: 0;
    padding-bottom: calc(var(--dock-inset) + 4.75rem);
  }

  @media (max-height: 520px) {
    .canvas.list {
      --dock-inset: max(0.75rem, env(safe-area-inset-bottom));
      padding: 0;
    }
  }

  @media (max-width: 700px) {
    .canvas.list {
      padding: 0;
    }

    .canvas.list::after {
      display: none;
    }
  }

  /* Leave the lower edge for the main actions on narrower boards. */
  @media (max-width: 1030px) {
    .canvas:has(:global(.dock)) :global(.svelte-flow__minimap.bottom) {
      bottom: calc(var(--dock-inset) + 4rem);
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
