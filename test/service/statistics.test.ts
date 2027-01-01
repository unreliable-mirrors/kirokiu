import { expect, test } from "bun:test";
import { Store } from "../../src/service/database.ts";
import { databaseFile } from "../../src/service/files.ts";
import { readStatistics } from "../../src/service/statistics.ts";
import { addPast } from "./past.ts";
import { World } from "./world.ts";

async function withPast(add: (store: Store) => void): Promise<World> {
  const world = await World.open();
  const store = new Store(databaseFile(world.home));
  add(store);
  store.close();
  return world;
}

test("stats tells for each sort what its last runs cost, how far off the expectations were, and on how many it rests", async () => {
  await using world = await withPast((store) => {
    for (let i = 0; i < 12; i++) addPast(store, { name: "slow tests", minutes: 8, processors: 2, memoryGiB: 3, waitedMinutes: 2 });
    addPast(store, { name: "slow tests", state: "failed", minutes: 1, processors: 2, memoryGiB: 4 });
    addPast(store, { name: "matches", project: "another", work: 100, minutes: 5 });
  });
  const [matches, slow] = readStatistics(world.home);
  expect(slow).toMatchObject({
    project: "a game",
    name: "slow tests",
    runs: 13,
    failed: 1,
    ms: { usual: { value: 480_000, runs: 10 }, off: { value: 0.25, runs: 10 } },
    msOfWork: null,
    processors: { usual: { value: 2, runs: 10 }, off: { value: 1, runs: 10 } },
    memoryGiB: { usual: { value: 4, runs: 10 }, off: { value: 1, runs: 10 } },
    waitedMs: { value: 120_000, runs: 10 },
  });
  expect(matches).toMatchObject({ name: "matches", runs: 1, msOfWork: { value: 3_000, runs: 1 } });

  const all = await world.kirokiu("stats");
  expect(all).toMatchObject({ exitCode: 0, stderr: "" });
  expect(all.stdout).toBe(`project  name        runs  failed  time   off   processors  off   peak memory  off   waited
another  matches     1     0       5 min  100%  2.0         100%  3.0 GiB      100%  1 min
a game   slow tests  13    1       8 min  25%   2.0         100%  4.0 GiB      100%  2 min
The numbers are of the last 10 runs at most; "off" is how far the expectation was from them.
`);
  const one = await world.kirokiu("stats", "slow tests");
  expect(one.stdout).toStartWith("a game, slow tests: 13 ended, 1 of them failed, the last one on ");
  expect(one.stdout.split("\n").slice(1).join("\n")).toBe(`  time        8 min, the median of the last 10 runs; the expectation was 25% off
  processors  2.0, the median of the last 10 runs; the expectation was 100% off
  peak memory 4.0 GiB, the highest of the last 10 runs; the expectation was 100% off
  waited      2 min, the median of the last 10 runs
`);
}, 60_000);

test("stats leaves out holds that let go at once, and says so", async () => {
  await using world = await withPast((store) => {
    for (let i = 0; i < 2; i++) addPast(store, { name: "gathered", hold: true, minutes: 20, processors: 3, memoryGiB: 4 });
    for (let i = 0; i < 12; i++) addPast(store, { name: "gathered", hold: true, minutes: 0.01, processors: 0.1, memoryGiB: 0.1 });
  });
  expect(readStatistics(world.home)).toMatchObject([
    {
      ...{ runs: 14, failed: 0, letGo: 12, ms: { usual: { value: 1_200_000, runs: 2 } } },
      ...{ processors: { usual: { value: 3, runs: 2 } }, memoryGiB: { usual: { value: 4, runs: 2 } } },
    },
  ]);
  const note = 'A hold that let go at once is in "runs" and "waited", and in no other number.\n';
  expect((await world.kirokiu("stats")).stdout).toEndWith(note);
  const one = await world.kirokiu("stats", "gathered");
  expect(one.stdout).toStartWith("a game, gathered: 14 ended, 0 of them failed, 12 let go at once and don't count, the last one on ");
}, 60_000);

test("stats works without a service and before the first run, starts nothing, and fails for a name that nobody has", async () => {
  await using world = await World.open();
  expect(await world.kirokiu("stats")).toEqual({ exitCode: 0, stdout: "No run has ended yet.\n", stderr: "" });
  expect(await world.kirokiu("stats", "x")).toEqual({ exitCode: 1, stdout: "No run called x has ended yet.\n", stderr: "" });
  expect(await Bun.file(databaseFile(world.home)).exists()).toBe(false);
}, 60_000);

test("stats works while the service runs and writes, and what wasn't measured is left out", async () => {
  await using world = await withPast((store) => void addPast(store, { name: "old", processors: null, memoryGiB: null }));
  const service = await world.readyService();
  expect((await world.kirokiu("run", "new", "--", process.execPath, "-e", "")).exitCode).toBe(0);
  const { stdout } = await world.kirokiu("stats");
  expect(stdout).toContain("a game");
  expect(stdout).toMatch(/new +1 +0 +\d/);
  expect(stdout).toMatch(/old +1 +0 +10 min +0% +- +- +- +- +1 min/);
  expect((await service.status()).pid).toBe(service.pid);
}, 60_000);
