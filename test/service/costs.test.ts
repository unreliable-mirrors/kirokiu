// What a run is expected to cost, by the rules of the architecture, "What a run costs".

import { expect, test } from "bun:test";
import { join } from "node:path";
import { defaultConfig } from "../../src/config.ts";
import { learnedCosts } from "../../src/service/costs.ts";
import { Store } from "../../src/service/database.ts";
import { addPast, type Past } from "./past.ts";
import { kirokiu, outcome, until, World } from "./world.ts";

const minute = 60_000;

/** What is expected after these, in minutes. */
function after(past: Past[], run: { name?: string; project?: string; work?: number | null } = {}) {
  const store = new Store(":memory:");
  for (const each of past) addPast(store, each);
  const { ms, ...rest } = learnedCosts(defaultConfig, store)({ project: "a game", name: "test", work: null, ...run });
  store.close();
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { minutes: round(ms / minute), processors: round(rest.processors), memoryGiB: round(rest.memoryGiB) };
}
const times = (count: number, past: Past = {}) => Array.from({ length: count }, () => past);
const ordinary = { minutes: 10, processors: 4, memoryGiB: 6 };

test("an unknown sort counts as an ordinary place for 10 minutes", () => {
  expect(after([])).toEqual(ordinary);
});

test("with fewer than 3 runs it is an ordinary place, or what was measured if that is more, with the time that is known", () => {
  expect(after(times(2, { minutes: 3, processors: 1, memoryGiB: 1 }))).toEqual({ ...ordinary, minutes: 3 });
  expect(after(times(1, { processors: 7, memoryGiB: 10 }))).toEqual({ minutes: 10, processors: 7, memoryGiB: 11 });
  expect(after(times(3, { minutes: 3, processors: 1, memoryGiB: 1 }))).toEqual({ minutes: 3, processors: 1, memoryGiB: 1.1 });
});

test("only the same project and name are the same sort", () => {
  const past = [...times(3, { name: "other" }), ...times(3, { project: "another" })];
  expect(after(past)).toEqual(ordinary);
  expect(after(past, { project: "another" })).toEqual({ minutes: 10, processors: 2, memoryGiB: 3.3 });
});

test("memory is the highest peak of the last 10 runs plus 10%, and older ones are forgotten", () => {
  const big = { memoryGiB: 8 };
  expect(after([big, ...times(9)]).memoryGiB).toBe(8.8);
  expect(after([big, ...times(10)]).memoryGiB).toBe(3.3);
});

test("processors are the 75th percentile of the averages", () => {
  expect(after([1, 2, 3, 4, 5].map((processors) => ({ processors }))).processors).toBe(4);
  expect(after([...times(9), { processors: 8 }]).processors).toBe(2);
});

test("failed runs count for memory and processors if they needed more, and never for time", () => {
  const failed: Past = { state: "failed", minutes: 1, memoryGiB: 5, processors: 3 };
  expect(after([...times(3), ...times(4, failed)])).toEqual({ minutes: 10, processors: 3, memoryGiB: 5.5 });
  expect(after(times(3, { ...failed, processors: 7, memoryGiB: 10 }))).toEqual({ minutes: 10, processors: 7, memoryGiB: 11 });
});

test("quick failures don't make a heavy sort look small", () => {
  const quick: Past = { state: "failed", minutes: 0.1, memoryGiB: 0.2, processors: 1 };
  const heavy: Past = { memoryGiB: 8, processors: 7 };
  expect(after(times(12, quick))).toEqual(ordinary);
  expect(after([...times(3, heavy), ...times(12, quick)])).toEqual({ minutes: 10, processors: 7, memoryGiB: 8.8 });
});

test("stopped and lost runs count only for memory, and not as one of the 3", () => {
  for (const state of ["stopped", "lost"] as const) {
    const cut: Past = { state, minutes: 1, memoryGiB: 5, processors: 0.1 };
    expect(after([...times(3), ...times(5, cut)])).toEqual({ minutes: 10, processors: 2, memoryGiB: 5.5 });
    expect(after(times(3, cut))).toEqual(ordinary);
  }
});

/** One that lets go at once, or whose caller was killed then: both look like this. */
const letGo: Past = { hold: true, minutes: 0.01, processors: 0.5, memoryGiB: 0.1 };
const heavyWork: Past = { minutes: 60, processors: 7, memoryGiB: 8 };
const heavyCost = { minutes: 60, processors: 7, memoryGiB: 8.8 };

for (const [what, hold] of [["run", false], ["held", true]] as const) {
  const before = after(times(3, { ...heavyWork, hold }));

  test(`holds that let go at once don't lower the processors of a heavy sort that is ${what}`, () => {
    expect(before.processors).toBe(7);
    expect(after([...times(3, { ...heavyWork, hold }), ...times(12, letGo)]).processors).toBe(7);
  });

  test(`holds that let go at once don't lower the memory of a heavy sort that is ${what}`, () => {
    expect(before.memoryGiB).toBe(8.8);
    expect(after([...times(3, { ...heavyWork, hold }), ...times(12, letGo)]).memoryGiB).toBe(8.8);
  });

  test(`holds that let go at once don't lower the time of a heavy sort that is ${what}`, () => {
    expect(before.minutes).toBe(60);
    expect(after([...times(3, { ...heavyWork, hold }), ...times(12, letGo)]).minutes).toBe(60);
  });

  test(`holds whose caller was killed don't lower what is expected of a heavy sort that is ${what}`, () => {
    const heavy = times(3, { ...heavyWork, hold });
    for (const state of ["passed", "stopped"] as const) {
      expect(after([...heavy, ...times(12, { ...letGo, state })])).toEqual(heavyCost);
      // In the middle of their work.
      const killed: Past = { hold: true, state, minutes: 15, processors: 2, memoryGiB: 2 };
      expect(after([...heavy, ...times(3, killed)])).toEqual(heavyCost);
    }
  });
}

test("a hold that did heavy work raises what is expected, of a sort that is run too", () => {
  const held: Past = { ...heavyWork, hold: true };
  expect(after([held])).toEqual(heavyCost);
  expect(after([...times(3), ...times(3, held)])).toEqual(heavyCost);
});

test("a hold counts from 10 s on, or if it used 10 s of one processor", () => {
  const memoryAfter = (seconds: number, processors: number) =>
    after([{ hold: true, minutes: seconds / 60, processors, memoryGiB: 8 }]).memoryGiB;
  expect([memoryAfter(9, 1), memoryAfter(10, 0)]).toEqual([6, 8.8]);
  expect([memoryAfter(2, 4), memoryAfter(2, 6)]).toEqual([6, 8.8]);
});

test("a sort that is only ever held never gets below an ordinary place for 10 minutes", () => {
  expect(after(times(10, { hold: true, minutes: 2, processors: 1, memoryGiB: 1 }))).toEqual(ordinary);
});

test("holds that let go at once don't push out what a failed run showed", () => {
  const failed: Past = { state: "failed", processors: 7, memoryGiB: 8 };
  expect(after([failed, ...times(12, letGo)])).toEqual({ ...heavyCost, minutes: 10 });
});

test("how long a hold took says nothing about a run with --work", () => {
  const past = [...times(3, { work: 100, minutes: 10 }), { ...heavyWork, hold: true }];
  expect(after(past, { work: 50 }).minutes).toBe(5);
});

test("one very slow run hardly changes what is expected", () => {
  const usual = Array.from({ length: 9 }, (_, i) => ({ minutes: 9 + i / 4 }));
  const before = after(usual).minutes;
  const slow = after([...usual, { minutes: 300 }]).minutes;
  expect(Math.abs(slow - before) / before).toBeLessThan(0.05);
});

test("runs from before anything was measured aren't zero: only their time counts", () => {
  const old: Past = { processors: null, memoryGiB: null, minutes: 4 };
  expect(after(times(10, old))).toEqual({ ...ordinary, minutes: 4 });
  expect(after([...times(3), ...times(10, old)])).toEqual({ minutes: 4, processors: 2, memoryGiB: 3.3 });
});

test("a run that was over before anybody could look needs no memory that is known", () => {
  expect(after(times(3, { memoryGiB: 0, minutes: 1 }))).toEqual({ ...ordinary, minutes: 1 });
});

test("with --work the time grows with it", () => {
  const past = [
    { work: 100, minutes: 10 },
    { work: 200, minutes: 20 },
    { work: 50, minutes: 5 },
  ];
  expect(after(past, { work: 1000 }).minutes).toBe(100);
});

test("if --work is given only sometimes, like is compared with like, or else with what there is", () => {
  const both = [...times(3, { work: 100, minutes: 10 }), ...times(3, { minutes: 2 })];
  expect(after(both, { work: 50 }).minutes).toBe(5);
  expect(after(both).minutes).toBe(2);
  expect(after(times(3, { minutes: 2 }), { work: 50 }).minutes).toBe(2);
  expect(after(times(3, { work: 100, minutes: 7 })).minutes).toBe(7);
});

test("a small sort stops counting as an ordinary place after 3 runs, and then several go together", async () => {
  await using world = await World.open();
  await world.readyService();
  const run = (...command: string[]) => world.spawn([...kirokiu, "run", "small", "--", ...command]);
  const stay = () => run(process.execPath, "-e", "await Bun.sleep(40_000)");
  const running = () => world.rows().filter(({ state }) => state === "running").length;
  const waiting = () => world.rows().filter(({ state }) => state === "waiting").length;

  // The computer of these tests has 8 processors, which are two ordinary places.
  const first = Array.from({ length: 4 }, stay);
  await until("two of them, and no more", () => running() === 2 && waiting() === 2);
  for (const each of first) each.kill("SIGKILL");
  await until("the end of all", () => running() + waiting() === 0);

  // Each goes on until its memory is known, as one without doesn't count. On a busy computer the first look may come late.
  for (let i = 0; i < 3; i++) {
    const small = run(process.execPath, "-e", "await Bun.stdin.text()");
    await until("its memory", () => (world.rows()[first.length + i]?.peakMemoryGiB ?? 0) > 0);
    small.stdin.end();
    expect((await outcome(small)).exitCode).toBe(0);
  }
  for (let i = 0; i < 4; i++) stay();
  await until("four at once", () => running() === 4);
  expect(world.rows().at(-1)!.expectedProcessors).toBeLessThan(2);
  expect(world.rows().at(-1)!.expectedMemoryGiB).toBeLessThan(1);
}, 60_000);

test("the service writes down what the whole computer uses", async () => {
  await using world = await World.open();
  await world.readyService();
  const store = new Store(join(world.home, "kirokiu.db"), 0, "read");
  const [row] = await until("a row", () => {
    const rows = store.computer(0);
    return rows.length > 0 && rows;
  });
  store.close();
  expect(row!.freeMemoryGiB).toBeGreaterThan(0.05);
  expect(row!.memoryGiB).toBeGreaterThan(0.05);
  expect(row!.processors).toBeGreaterThanOrEqual(0);
  expect(row).toMatchObject({ running: 0, waiting: 0 });
}, 60_000);
