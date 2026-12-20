# Guided Memory Placement

## Capture and publication

**Save** commits the Markdown and a fallback point at the current viewport center to SQLite. It does not create a temporary card, ask for a review or reorganize the board. The editor closes after acknowledgement. Enrichment continues on the server even when the owner leaves.

The worker and MCP use `src/lib/server/placement.ts` and `findClusterPosition` in `src/lib/cluster-layout.ts`. Inside a short SQLite write transaction, the server compares the new card to the current active cards. Weighted Jaccard similarity counts a shared topic twice as much as a broad tag. Search starts near the closest match, or at the capture point if no labels match, and expands until a slot is clear. Only the new card is inserted. Archived cards do not participate. No model is called to compute positions.

The server cannot measure DOM nodes. It reserves 320px width and estimates height conservatively from the title, a capped Markdown area, labels and collapsed links. Expanding links or editing a published card can change its size; this never triggers a reflow. Manual reorganization uses Svelte Flow measurements where available, with a 320×220 fallback.

The card appears through the normal live snapshot. `src/lib/board-controls.svelte.ts` correlates the latest successful capture only in the originating tab. After Svelte Flow measures the node, the tab pans once at its current zoom (instant with reduced motion). A full-width list, a dialog, an active drag, a viewport gesture or a layout preview defers the pan. Explicitly locating another memory or fitting filter results cancels a pending capture pan. Other tabs and reloads just receive the card.

## Manual reorganization

Only **Reorganize** starts a full-board preview. Complete-link grouping requires at least 0.25 similarity between every pair in a group, keeping bridge cards from joining unrelated groups. Groups are packed into compact islands. Card gaps start at 24px and increase as cohesion falls; separate islands have a 160px gap.

Cancel discards proposals and restores the previous viewport. Apply writes only changed positions. A new, removed, archived, restored or moved card invalidates the preview: Apply is disabled until the owner cancels and starts a fresh preview. The server checks the reviewed positions and active IDs inside a write transaction before applying a batch, covering changes not yet seen by the tab. A failed write returns to the confirmed board.
