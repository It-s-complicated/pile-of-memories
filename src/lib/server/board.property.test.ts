// Check what a second session can recover after a save or an owner decision.
// Each generated history uses the real migrations, writes, reads and a database reopen.
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vite-plus/test";
import { seedBoard } from "../../../e2e/seed";
import { claimCapture, publishCapture, saveCapture } from "./captures";
import { getBoardSnapshot, listCards, removeCard, updateCard } from "./database";
import { openDatabase } from "./db/migrate";
import { listRelationships, setRelationshipDecision } from "./relationships";
import { changeTheme, listThemes } from "./themes";

let board: ReturnType<typeof openDatabase>;
vi.mock("./db/client", () => ({ getDb: () => board.db }));

async function onBoard(run: (reopen: () => void) => Promise<void>, seed?: (path: string) => void) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "board-oracle-"));
  const file = join(dir.path, "board.sqlite");
  seed?.(file);
  board = openDatabase(file, true);
  try {
    await run(() => {
      board.close();
      board = openDatabase(file);
    });
  } finally {
    if (board.db.$client.isOpen) board.close();
  }
}

const retries = fc.array(fc.constantFrom("retry", "different"), { maxLength: 4 });
const fragments = fc.constantFrom("    code", "🌊", "**tea**", "\r\n", " + %", "話", "  ");
const original = { x: 23, y: -7 };

oracleProperty({
  id: "capture.receipt",
  owns: ["src/lib/server/captures.ts", "src/lib/server/database.ts#removeCard"],
  law: {
    statement: "One saved draft survives retries and restarts, publishes once, and stays deleted.",
    authority: "DATABASE_SCHEMA.md, Saved captures",
    limits: "One capture ID, sequential retries and a single worker without external enrichment.",
  },
  histories: {
    arbitrary: fc.record({
      parts: fc.array(fragments, { maxLength: 8 }),
      before: retries,
      after: retries,
    }),
    runs: 16,
    fixedSeeds: [42],
    states: ["retry after edit"],
    constructed: [
      {
        name: "a late retry",
        enters: ["retry after edit"],
        build: (base) => ({ ...base, after: [...base.after.slice(0, 3), "retry"] }),
      },
    ],
    fixed: [
      {
        name: "lost response",
        history: { parts: ["    code", "\r\n"], before: ["retry"], after: ["different", "retry"] },
      },
    ],
  },
  resolve: ({ parts, before, after }) => ({ body: "  Journal\n" + parts.join(""), before, after }),
  reached: ({ after }) => (after.includes("retry") ? ["retry after edit"] : []),
  // The original request determines all replies, even if a retry comes from
  // another viewport, or after the owner has edited the published card.
  model({ body, before, after }) {
    const reply = (attempt: string) => (attempt === "retry" ? "saved" : "changed");
    return [
      "saved",
      ...before.map(reply),
      { pending: [body], visible: [] },
      true,
      false,
      { pending: [], visible: [{ body, position: original }] },
      ...after.map(reply),
      { pending: [], visible: [{ body: "Owner edit", position: original }] },
      "unavailable",
      { pending: [], visible: [] },
    ];
  },
  async driver({ body, before, after }, observe) {
    await onBoard(async (reopen) => {
      const request = {
        id: "12345678-0000-4000-8000-000000000001",
        body,
        position: { ...original },
      };
      async function attempt(action: string) {
        observe(
          action,
          await saveCapture({
            ...request,
            body: action === "retry" ? body : body + "!",
            position: { x: 600, y: 450 },
          }),
        );
      }
      async function snapshot(step: string) {
        const { pendingMemories, memories } = await getBoardSnapshot();
        observe(step, {
          pending: pendingMemories.map((draft) => draft.body),
          visible: memories.map(({ body, position }) => ({ body, position })),
        });
      }
      observe("save", await saveCapture(request));
      for (const action of before) await attempt(action);
      reopen();
      await snapshot("waiting");
      const lease = await claimCapture();
      if (!lease) {
        observe("publish", "no waiting capture");
        return;
      }
      observe("publish", await publishCapture(lease));
      observe("repeat publication", await publishCapture(lease));
      await snapshot("published");
      await updateCard(request.id, { body: "Owner edit" });
      for (const action of after) await attempt(action);
      await snapshot("edited");
      await removeCard(request.id);
      reopen();
      observe("retry after deletion", await saveCapture(request));
      await snapshot("deleted");
    });
  },
  check: (_, trace, expected) =>
    differs(
      "save through deletion",
      "receipt",
      trace.map((item) => item.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "a viewport change makes a retry conflict",
      history: { fixed: "lost response" },
      law: "receipt",
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "retry" ? { ...entry, value: "changed" } : entry,
        ),
    },
  ],
});

const choice = fc.constantFrom("include", "exclude", "confirmed", "manual", "rejected", "undo");
oracleProperty({
  id: "owner.decisions",
  owns: [
    "src/lib/server/themes.ts#changeTheme",
    "src/lib/server/relationships.ts#setRelationshipDecision",
  ],
  law: {
    statement: "Archive hides both kinds of owner decisions. Restore recovers each independently.",
    authority: "DATABASE_SCHEMA.md, Living Themes and Relationships",
    limits: "One new member, one pair without generated evidence, one active theme.",
  },
  histories: {
    arbitrary: fc.array(choice, { minLength: 1, maxLength: 8 }),
    runs: 16,
    fixedSeeds: [42],
    states: ["both decisions"],
    constructed: [
      {
        name: "a member with a confirmed link",
        enters: ["both decisions"],
        build: (base) => [...base.slice(0, 6), "include", "confirmed"],
      },
    ],
    fixed: [{ name: "two removals", history: ["include", "manual", "exclude", "rejected"] }],
  },
  // A decision about a pair cannot overwrite a decision about a theme, or vice versa.
  model(steps) {
    const member = steps.findLast((s) => s === "include" || s === "exclude");
    const pair = steps.findLast((s) => s !== "include" && s !== "exclude");
    const visible = {
      included: member === "include",
      excluded: member === "exclude",
      links: !pair || pair === "undo" || pair === "rejected" ? [] : [pair],
      rejected: pair === "rejected",
    };
    return [visible, { included: false, excluded: false, links: [], rejected: false }, visible];
  },
  reached: (_, __, expected) =>
    expected[0].included && expected[0].links.length > 0 ? ["both decisions"] : [],
  async driver(steps, observe) {
    await onBoard(async (reopen) => {
      const cards = await listCards();
      const target = cards.find((card) => card.title === "Kitchen radio")!.id;
      const peer = cards.find((card) => card.title === "Lantern ferry")!.id;
      const reading = async () =>
        (await listThemes()).find((theme) => theme.title === "After dark")!;
      for (const step of steps) {
        if (step === "include" || step === "exclude") {
          const { id, updatedAt } = await reading();
          changeTheme({
            action: "membership",
            id,
            updatedAt,
            cardId: target,
            include: step === "include",
          });
        } else {
          setRelationshipDecision(target, peer, step === "undo" ? null : step);
        }
      }
      async function inspect(checkpoint: string) {
        const theme = await reading();
        // Read from the other endpoint to exercise symmetry.
        const { links, rejectedIds } = listRelationships(peer, "fixture");
        observe(checkpoint, {
          included: theme.cardIds.includes(target),
          excluded: theme.excludedIds.includes(target),
          links: links.filter((link) => link.id === target).map((link) => link.decision),
          rejected: rejectedIds.includes(target),
        });
      }
      await inspect("before archive");
      await updateCard(target, { archived: true });
      reopen();
      await inspect("archived");
      await updateCard(target, { archived: false });
      await inspect("restored");
    }, seedBoard);
  },
  check: (_, trace, expected) =>
    differs(
      "archive and restore",
      "ownership",
      trace.map((item) => item.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "archive forgets the owner's decisions",
      history: { fixed: "two removals" },
      law: "ownership",
      corrupt: ([before, hidden, restored]) => [
        before,
        hidden,
        { ...restored, value: hidden.value },
      ],
    },
  ],
});
