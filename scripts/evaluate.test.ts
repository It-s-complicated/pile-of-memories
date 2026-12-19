import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";

const pack = {
  hash: "fixture",
  seeds: [2, 0, 1],
  groups: [{ text: "private markdown", score: 0.917 }],
  ranks: {
    left: [[0, 2, 2, 3, 4], [9], [2, 0, 0, 10, 1]],
    right: [[3, 2, 1], [8], [1, 3, 10]],
  },
};
const judgments = {
  hash: "fixture",
  ratings: { "0:2": 3, "0:3": 0, "2:10": 2, "1:2": 1, "0:4": 3 },
};
let cwd: string;
const save = (name: string, value: unknown) =>
  writeFileSync(join(cwd, name), JSON.stringify(value));
const read = (name: string) => JSON.parse(readFileSync(join(cwd, name), "utf8"));
const input = ".data/pack.json";
const ratings = ".data/ratings.json";
const output = ".data/out.json";

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "evaluate-"));
  mkdirSync(join(cwd, ".data"));
  save(input, pack);
  save(ratings, judgments);
});
afterEach(() => rmSync(cwd, { force: true, recursive: true }));

function run(...args: string[]) {
  return spawnSync(process.execPath, [resolve("scripts/evaluate.ts"), ...args], {
    cwd,
    env: {},
    encoding: "utf8",
  });
}
const subset = ["--first", "2", "--k", "2"];
const score = ["score", input, output, "--ratings", ratings, ...subset];

it("blinds the unordered union, independent of method and within-cutoff rank order", () => {
  const result = run("blind", input, output, ...subset);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout + result.stderr).toBe("");
  expect(statSync(join(cwd, output)).mode & 0o777).toBe(0o600);
  expect(read(output)).toEqual({
    hash: "fixture",
    ratings: { "0:2": null, "2:10": null, "0:3": null, "1:2": null, "2:3": null },
  });
  save(input, {
    hash: pack.hash,
    seeds: pack.seeds,
    ranks: { renamed: pack.ranks.right, other: [[3, 2], null, [10, 0]] },
  });
  const second = ".data/again.json";
  expect(run("blind", input, second, ...subset).status).toBe(0);
  expect(readFileSync(join(cwd, second))).toEqual(readFileSync(join(cwd, output)));
});

it("reuses sparse judgments, counts both directions, and never backfills an unrated slot", () => {
  const result = run(...score);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout + result.stderr).toBe("");
  const full = { complete: true, slots: 2, displayed: 2, rated: 2, coverage: 1 };
  const zero = { ...full, seed: 0, mean: 1.5, useful: 0.5, surprises: 0.5, unrelated: 0.5 };
  expect(read(output)).toEqual({
    hash: "fixture",
    k: 2,
    complete: false,
    results: [
      {
        method: "left",
        complete: true,
        slots: 4,
        displayed: 4,
        rated: 4,
        coverage: 1,
        mean: 2,
        useful: 0.75,
        surprises: 0.5,
        unrelated: 0.25,
        perSeed: [{ ...full, seed: 2, mean: 2.5, useful: 1, surprises: 0.5, unrelated: 0 }, zero],
      },
      {
        method: "right",
        complete: false,
        slots: 4,
        displayed: 4,
        rated: 3,
        coverage: 0.75,
        mean: 4 / 3,
        useful: 1 / 3,
        surprises: 1 / 3,
        unrelated: 1 / 3,
        perSeed: [
          {
            seed: 2,
            complete: false,
            slots: 2,
            displayed: 2,
            rated: 1,
            coverage: 0.5,
            mean: 1,
            useful: 0,
            surprises: 0,
            unrelated: 0,
          },
          zero,
        ],
      },
    ],
  });
});

it("round-trips an unfinished worksheet, exposing only selected UUIDs and flagging short lists", () => {
  const cardIds = Array.from({ length: 4 }, () => crypto.randomUUID());
  save(input, { hash: pack.hash, seeds: [0, 2], cardIds, ranks: { one: [[3], null, [3]] } });
  const sheet = ".data/sheet.json";
  expect(run("blind", input, sheet, "--ratings", ratings).status).toBe(0);
  expect(read(sheet)).toEqual({
    hash: pack.hash,
    cardIds: { 0: cardIds[0], 2: cardIds[2], 3: cardIds[3] },
    ratings: { "0:3": 0, "2:3": null },
  });
  expect(run("score", input, output, "--ratings", sheet).status).toBe(0);
  expect(read(output).results[0].perSeed).toMatchObject([
    {
      seed: 0,
      complete: false,
      slots: 5,
      displayed: 1,
      rated: 1,
      coverage: 1,
      mean: 0,
      unrelated: 1,
    },
    {
      seed: 2,
      complete: false,
      displayed: 1,
      rated: 0,
      coverage: 0,
      mean: null,
      useful: null,
      surprises: null,
      unrelated: null,
    },
  ]);
});

it("rejects mismatched hashes without printing input or writing results", () => {
  save(ratings, { ...judgments, hash: "private mismatch" });
  for (const command of ["score", "blind"]) {
    const result = run(command, ...score.slice(1));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/hash/);
    expect(result.stdout + result.stderr).not.toContain("private");
    expect(existsSync(join(cwd, output))).toBe(false);
  }
});

it.each([{ "0:1": 4 }, { "10:2": 0 }, { "0:1": "private" }])(
  "rejects invalid ratings without logging them",
  (invalid) => {
    save(ratings, { hash: pack.hash, ratings: invalid });
    const result = run(...score);
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).not.toContain("private");
    expect(existsSync(join(cwd, output))).toBe(false);
  },
);

it("refuses to overwrite judgments, follow input links or write outside .data", () => {
  expect(run("blind", input, ratings).status).toBe(1);
  expect(read(ratings)).toEqual(judgments);
  symlinkSync(join(cwd, input), join(cwd, ".data/link.json"));
  expect(run("blind", ".data/link.json", output).status).toBe(1);
  expect(run("blind", input, ".data/../exposed.json").status).toBe(1);
  expect(existsSync(join(cwd, "exposed.json"))).toBe(false);
});
