// Check what a second session can recover after a save or an owner decision.
// Each generated history uses the real migrations, writes, reads and a database reopen.
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { differs, oracleProperty, pass, useOracleClock } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vite-plus/test";
import { seedBoard } from "../../../e2e/seed";
import { claimCapture, publishCapture, retryCapture, saveCapture } from "./captures";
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

// A second phone save can finish while the first worker is missing or waiting
// to retry. Once reclaimed, only the new worker can publish the first save.
const deadlines = { abandoned: 90_000, "first retry": 5_000, "second retry": 20_000 };
const firstId = "12345678-0000-4000-8000-000000000002";
const secondId = "12345678-0000-4000-8000-000000000001";
oracleProperty({
  id: "capture.recovery",
  owns: ["src/lib/server/captures.ts"],
  law: {
    statement:
      "Each save can be claimed when due. Late replies cannot replace or delay its successor.",
    authority: "DATABASE_SCHEMA.md, Saved captures and README.md, Installation and runtime",
    limits: "Two saves on one SQLite board, controlled time and no provider calls.",
  },
  histories: {
    arbitrary: fc.record({
      scenario: fc.constantFrom("abandoned", "first retry", "second retry"),
      workMs: fc.integer({ min: 0, max: 59_999 }),
      finishMs: fc.integer({ min: 1, max: deadlines.abandoned - 1 }),
      sameBody: fc.boolean(),
    }),
    runs: 12,
    fixedSeeds: [42],
    states: ["abandoned", "first retry", "second retry"],
    constructed: [
      {
        name: "lost worker",
        enters: ["abandoned"],
        build: (base) => ({ ...base, scenario: "abandoned", finishMs: deadlines.abandoned - 1 }),
      },
      {
        name: "one provider failure",
        enters: ["first retry"],
        build: (base) => ({ ...base, scenario: "first retry" }),
      },
      {
        name: "two provider failures",
        enters: ["second retry"],
        build: (base) => ({ ...base, scenario: "second retry", sameBody: true }),
      },
    ],
  },
  resolve: ({ sameBody, ...plan }) => ({
    ...plan,
    first: { id: firstId, body: "Last ferry" },
    second: { id: secondId, body: sameBody ? "Last ferry" : "First train" },
  }),
  // The old reply is delivered only after a replacement actually claimed the draft.
  reached: ({ scenario }, trace) =>
    trace.some((item) => item.checkpoint === "stale reply") ? [scenario] : [],
  // Capture order wins even when both ID order and publication order are reversed.
  model: ({ first, second }) => ({
    claim: { receipt: "saved", id: first.id },
    waiting: { receipt: "saved", pending: [first], visible: [second] },
    due: { expired: false, reclaimed: first.id },
    finished: { duplicate: null, published: true, pending: [], visible: [first, second] },
  }),
  async driver({ scenario, workMs, finishMs, first, second }, observe) {
    await onBoard(async (reopen) => {
      const clock = useOracleClock();
      try {
        const content = ({ id, body }: typeof first) => ({ id, body });
        async function snapshot() {
          const { pendingMemories, memories } = await getBoardSnapshot();
          return {
            pending: pendingMemories.map(content),
            visible: memories.filter((card) => !card.archived).map(content),
          };
        }
        const saved = await saveCapture({ ...first, position: { ...original } });
        let old = await claimCapture();
        if (old && scenario === "second retry") {
          await retryCapture(old);
          vi.advanceTimersByTime(deadlines["first retry"]);
          old = await claimCapture();
        }
        observe("claim", { receipt: saved, id: old?.input.id });
        if (!old) return;
        if (scenario !== "abandoned") {
          vi.advanceTimersByTime(workMs);
          await retryCapture(old);
        }
        vi.advanceTimersByTime(deadlines[scenario] - 1);
        reopen();
        observe("one millisecond early", (await claimCapture())?.input.id ?? null);
        const receipt = await saveCapture({ ...second, position: { ...original } });
        const other = await claimCapture();
        if (other) await publishCapture(other);
        observe("waiting", { receipt, ...(await snapshot()) });

        vi.advanceTimersByTime(1);
        const expired = await publishCapture(old);
        await retryCapture(old);
        const replacement = await claimCapture();
        observe("due", { expired, reclaimed: replacement?.input.id });
        if (!replacement) return;

        // A late retry must not shorten the replacement's lease.
        vi.advanceTimersByTime(1);
        await retryCapture(old);
        observe("stale reply", await publishCapture(old));
        vi.advanceTimersByTime(finishMs - 1);
        const duplicate = (await claimCapture())?.input.id ?? null;
        const published = await publishCapture(replacement);
        reopen();
        observe("finished", { duplicate, published, ...(await snapshot()) });
      } finally {
        clock.release();
      }
    });
  },
  check: (_, [claim, early, waiting, due, stale, finished], expected) =>
    differs("claim", "first worker", claim?.value, expected.claim) ??
    differs("one millisecond early", "availability", early?.value, null) ??
    differs("waiting", "independent saves", waiting?.value, expected.waiting) ??
    differs("due", "reclaim", due?.value, expected.due) ??
    differs("stale reply", "obsolete worker", stale?.value, false) ??
    differs("finished", "current worker", finished?.value, expected.finished) ??
    pass,
  calibrations: [
    {
      name: "a worker gets the draft one millisecond early",
      history: { constructed: "two provider failures" },
      law: "availability",
      corrupt: ([claim, early, ...rest]) => [claim, { ...early, value: firstId }, ...rest],
    },
    {
      name: "a stale reply wins after reclaim",
      history: { constructed: "lost worker" },
      law: "obsolete worker",
      corrupt: (trace) =>
        trace.map((item) => (item.checkpoint === "stale reply" ? { ...item, value: true } : item)),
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
    statement: "Each decision updates only its target. Archive hides it until restore.",
    authority: "DATABASE_SCHEMA.md, Living Themes and Relationships",
    limits: "One active theme, a changing pair and an untouched pair without generated evidence.",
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
  // Read each prefix before another choice can mask a lost decision.
  model(steps) {
    const state = (prefix: typeof steps) => {
      const member = prefix.findLast((s) => s === "include" || s === "exclude");
      const pair = prefix.findLast((s) => s !== "include" && s !== "exclude");
      return {
        included: member === "include",
        excluded: member === "exclude",
        links: !pair || pair === "undo" || pair === "rejected" ? [] : [pair],
        rejected: pair === "rejected",
        marketMember: true,
        marketLink: "manual",
      };
    };
    const visible = steps.map((_, i) => state(steps.slice(0, i + 1)));
    return [...visible, state([]), state(steps)];
  },
  reached: (_, __, expected) =>
    expected.some((s) => s.included && s.links.length > 0) ? ["both decisions"] : [],
  async driver(steps, observe) {
    await onBoard(async (reopen) => {
      const cards = await listCards();
      const target = cards.find((card) => card.title === "Kitchen radio")!.id;
      const peer = cards.find((card) => card.title === "Lantern ferry")!.id;
      const market = cards.find((card) => card.title === "Night market")!.id;
      setRelationshipDecision(peer, market, "manual");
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
        await inspect(step);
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
          marketMember: theme.cardIds.includes(market),
          marketLink: links.find((link) => link.id === market)?.decision,
        });
      }
      await updateCard(target, { archived: true });
      reopen();
      await inspect("archived");
      await updateCard(target, { archived: false });
      await inspect("restored");
    }, seedBoard);
  },
  check(_, trace, expected) {
    for (const [i, state] of expected.entries()) {
      const item = trace[i];
      const diff = differs(item?.checkpoint ?? "missing decision", "ownership", item?.value, state);
      if (diff) return diff;
    }
    return pass;
  },
  calibrations: [
    {
      name: "archive forgets the owner's decisions",
      history: { fixed: "two removals" },
      law: "ownership",
      corrupt: (trace) =>
        trace.map((item, i) =>
          item.checkpoint === "restored" ? { ...item, value: trace[i - 1].value } : item,
        ),
    },
  ],
});
