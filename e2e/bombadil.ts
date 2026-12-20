import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "@playwright/test";
import * as z from "zod";
import { withBoard } from "./with-board.ts";

// A time limit can expire during sign-in, even before an eventual property
// reaches its deadline. Check the actual states, not the available actions.
const observation = z.object({
  view: z.enum(["Board", "List"]),
  filters: z.boolean(),
  themes: z.boolean(),
  searching: z.boolean(),
  selected: z.array(z.string()),
  onlyThemes: z.boolean(),
  canSave: z.boolean(),
  total: z.number(),
});

async function checkExploration(trace: string) {
  const reader = spawn("bombadil", ["trace", trace, "--json", "--drop-excluded"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(reader, "exit");
  const reached = {
    Board: 0,
    List: 0,
    Filters: 0,
    Search: 0,
    Themes: 0,
    "Overlapping themes": 0,
    "Valid draft": 0,
    "After publication": 0,
  };
  for await (const line of createInterface({ input: reader.stdout })) {
    for (const cell of JSON.parse(line).metadata?.snapshots ?? []) {
      if (cell.name !== "workspace" || !cell.value) continue;
      const value = observation.parse(cell.value);
      reached[value.view]++;
      if (value.filters) reached.Filters++;
      if (value.searching) reached.Search++;
      if (value.themes) reached.Themes++;
      if (value.onlyThemes && value.selected.length === 2) reached["Overlapping themes"]++;
      if (value.canSave) reached["Valid draft"]++;
      if (value.total > 4) reached["After publication"]++;
    }
  }
  const [code] = await exited;
  if (code !== 0) throw new Error("Cannot read the Bombadil trace");
  console.log("Browser states observed during exploration");
  console.table(reached);
  const missing = Object.entries(reached)
    .filter(([, count]) => !count)
    .map(([name]) => name);
  if (missing.length)
    throw new Error(`Incomplete exploration. Did not reach ${missing.join(", ")}`);
}

await withBoard("Bombadil", async (origin) => {
  const replay = process.env.BOMBADIL_REPLAY;
  const shell = process.env.BOMBADIL_SHELL;
  const trace = join(mkdtempSync(".data/bombadil-"), "board.bin");
  const run = spawn(
    "bombadil",
    [
      "browser",
      "test",
      origin,
      "e2e/board.bombadil.ts",
      "--headless",
      ...(shell ? ["--chrome-variant", "headless-shell"] : ["--no-screenshots"]),
      "--width",
      "390",
      "--height",
      "844",
      "--output-path",
      trace,
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
      ...(replay ? ["--reproduce", replay] : ["--exit-on-violation", "--time-limit", "30s"]),
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CHROME: shell || chromium.executablePath(),
      },
      stdio: "inherit",
    },
  );
  const [code] = await once(run, "exit");
  console.log(`Board trace: ${trace}`);
  if (code !== 0) process.exitCode = code ?? 1;
  else if (!replay) await checkExploration(trace);
});
