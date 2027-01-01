// The numbers of the history, and that nobody has to wait for them.

import { expect, test } from "bun:test";
import { makeUpHistory } from "../../scripts/make-history.ts";
import { Store } from "../../src/service/database.ts";
import { dayBefore, Days, History, howFarOff, pieceRuns, type HistoryWorld } from "../../src/service/history.ts";
import type { AllHistory, HistoryQuestion, SortHistory } from "../../src/service/page-protocol.ts";
import { statisticsIn } from "../../src/service/statistics.ts";
import { addPast, type Past } from "./past.ts";

const minute = 60_000;
/** A Wednesday at noon, by the clock of this computer. */
const now = new Date(2026, 5, 17, 12).getTime();
/** About noon, so many days ago. */
const ago = (days: number) => dayBefore(now, days) + 12 * 60 * minute;
const everything: HistoryQuestion = { days: null, project: null, requester: null, sort: null };

function pastOf(...runs: Past[]) {
  const store = new Store(":memory:");
  for (const run of runs) addPast(store, { endedAt: ago(0), ...run });
  return store;
}
const open = (store: HistoryWorld["store"], more: Partial<HistoryWorld> = {}) => new History({ store, now: () => now, hasLog: () => true, ...more });
const all = async (store: Store, question: Partial<HistoryQuestion> = {}) =>
  (await open(store).look({ ...everything, ...question }, () => true)) as AllHistory;
const one = async (store: Store, more: Partial<HistoryWorld> = {}) =>
  (await open(store, more).look({ ...everything, sort: { project: "a game", name: "test" } }, () => true)) as SortHistory;

test("every number of every sort is the one that `kirokiu stats` tells", async () => {
  const store = new Store(":memory:");
  makeUpHistory(store, 3_000, now);
  const told = statisticsIn(store);
  const { sorts, moreSorts, totals } = await all(store);
  const byName = (a: { project: string; name: string }, b: typeof a) => (a.project + a.name < b.project + b.name ? -1 : 1);
  expect(sorts.map(({ ranMs: _, waitedInAllMs: __, ...sort }) => sort).sort(byName)).toEqual(told.sort(byName));
  // The past has all that could make a difference.
  expect({ moreSorts, hasLetGo: told.some(({ letGo }) => letGo > 0), hasSlept: totals.slept > 0, isMany: told.length > 20 }).toEqual({
    ...{ moreSorts: 0, hasLetGo: true, hasSlept: true, isMany: true },
  });
  expect((await one(store)).statistics).toEqual(told.find(({ project, name }) => project === "a game" && name === "test")!);
});

test("a run counts on the day on which it ended, with all its time, and days without runs are there and empty", async () => {
  const { periods, step, totals } = await all(
    pastOf(
      { endedAt: ago(0), minutes: 30, waitedMinutes: 10 },
      { endedAt: ago(0), minutes: 20, waitedMinutes: 5, state: "failed" },
      // It began the day before.
      { endedAt: ago(2), minutes: 24 * 60, waitedMinutes: 0, state: "stopped" },
    ),
  );
  const empty = { passed: 0, failed: 0, cutShort: 0, ranMs: 0, waitedMs: 0 };
  expect(step).toBe("day");
  expect(periods).toEqual([
    ...[6, 5, 4, 3].map((days) => ({ at: dayBefore(now, days), ...empty })),
    { at: dayBefore(now, 2), ...empty, cutShort: 1, ranMs: 24 * 60 * minute },
    { at: dayBefore(now, 1), ...empty },
    { at: dayBefore(now, 0), ...empty, passed: 1, failed: 1, ranMs: 50 * minute, waitedMs: 15 * minute },
  ]);
  expect(totals).toEqual({ runs: 3, failed: 1, cutShort: 1, ranMs: (24 * 60 + 50) * minute, waitedMs: 15 * minute, slept: 0, gaveUp: 0, gaveUpMs: 0 });
});

test("one that gave up waiting is told apart, and is in no other number", async () => {
  const store = pastOf({}, { neverStarted: true, state: "stopped", waitedMinutes: 40 });
  const { totals, periods, sorts } = await all(store);
  expect(totals).toMatchObject({ runs: 1, waitedMs: minute, gaveUp: 1, gaveUpMs: 40 * minute });
  expect([periods.at(-1)!.cutShort, sorts[0]!.runs]).toEqual([0, 1]);
  expect((await one(store)).runs).toMatchObject([{ state: "stopped", ms: null, waitedMs: 40 * minute }, { state: "passed", ms: 10 * minute }]);
});

test("a run during which the computer slept counts, but how long it took is in no time, and is said to be with sleep", async () => {
  const store = pastOf({ minutes: 10 }, { minutes: 600, waitedMinutes: 3, memoryGiB: 5, slept: true });
  const { totals, periods, sorts, expectations } = await all(store);
  expect(totals).toMatchObject({ runs: 2, slept: 1, ranMs: 10 * minute, waitedMs: 4 * minute });
  expect([periods.at(-1)!.ranMs, sorts[0]!.ranMs, sorts[0]!.ms.usual]).toEqual([10 * minute, 10 * minute, { value: 10 * minute, runs: 1 }]);
  expect(Object.values(expectations.ms).reduce((sum, runs) => sum + runs)).toBe(1);
  const history = await one(store);
  expect(history.periods.at(-1)).toMatchObject({ runs: 2, ms: 10 * minute, memoryGiB: 5 });
  expect(history.runs).toMatchObject([{ slept: true, processors: null, memoryGiB: 5 }, { slept: false }]);
});

test("a hold that let go at once counts as a run that waited, and not for costs or expectations", async () => {
  const { totals, sorts, expectations } = await all(pastOf({ hold: true, minutes: 0.01, processors: 0.1, memoryGiB: 0.1, waitedMinutes: 7 }));
  expect(totals).toMatchObject({ runs: 1, waitedMs: 7 * minute });
  expect(sorts[0]).toMatchObject({ letGo: 1, ms: { usual: null }, processors: { usual: null }, memoryGiB: { usual: null } });
  for (const of of Object.values(expectations)) expect(Object.values(of)).toEqual([0, 0, 0, 0, 0]);
});

test("what was never measured is unknown and not zero, and so is a peak of 0", async () => {
  const store = pastOf({ processors: null, memoryGiB: null }, { memoryGiB: 0 });
  const { expectations } = await all(store);
  const sums = Object.values(expectations).map((of) => Object.values(of).reduce((sum, runs) => sum + runs));
  expect(sums).toEqual([2, 1, 0]);
  const { periods, runs, statistics } = await one(store);
  expect([periods.at(-1)!.memoryGiB, statistics!.memoryGiB.usual]).toEqual([null, null]);
  expect(runs.map(({ processors, memoryGiB }) => [processors, memoryGiB])).toEqual([[2, null], [null, null]]);
});

test("expected against real: from 20% less to 25% more is as expected, and a run that was stopped says nothing", async () => {
  expect([49, 50, 79, 80, 125, 126, 200, 201].map((real) => howFarOff(100, real))).toEqual(["farLess", "less", "less", "right", "right", "more", "more", "farMore"]);
  const expected = { processors: 2, memoryGiB: 2, ms: 10 * minute };
  const { expectations } = await all(
    pastOf(
      { expected, minutes: 10, memoryGiB: 5 },
      { expected, minutes: 15, memoryGiB: 2 },
      { expected, minutes: 1, memoryGiB: 1, state: "stopped" },
      { expected, minutes: 1, memoryGiB: 3, state: "failed" },
    ),
  );
  const none = { farLess: 0, less: 0, right: 0, more: 0, farMore: 0 };
  expect(expectations).toEqual({
    // How long a failed one took says nothing either.
    ms: { ...none, right: 1, more: 1 },
    processors: { ...none, right: 3 },
    memoryGiB: { ...none, right: 1, more: 1, farMore: 1 },
  });
});

test("days begin at midnight and today is one of them, and project, requester and time go together", async () => {
  const store = pastOf(
    { name: "old", endedAt: dayBefore(now, 6) - 1 },
    { name: "first", endedAt: dayBefore(now, 6) },
    { name: "theirs", project: "a shop", requester: "sam" },
    { name: "ours", requester: "sam" },
  );
  const names = async (question: Partial<HistoryQuestion>) => (await all(store, question)).sorts.map(({ name }) => name).sort();
  expect(await names({ days: 7 })).toEqual(["first", "ours", "theirs"]);
  expect(await names({ days: 1 })).toEqual(["ours", "theirs"]);
  expect(await names({ requester: "sam" })).toEqual(["ours", "theirs"]);
  expect(await names({ requester: "sam", project: "a game", days: 1 })).toEqual(["ours"]);
  const { projects, requesters, totals } = await all(store, { project: "nobody's" });
  expect({ projects, requesters, runs: totals.runs }).toEqual({ projects: ["a game", "a shop"], requesters: ["sam"], runs: 0 });
});

test("a long past is shown by week, from Monday, and a longer one by month, and no run is missing", async () => {
  for (const [days, step] of [[91, "day"], [92, "week"], [643, "week"], [644, "month"]] as const) {
    const { periods, ...rest } = await all(pastOf({ endedAt: ago(days) }, { endedAt: ago(40) }, {}));
    expect({ days, step: rest.step }).toEqual({ days, step });
    expect(periods.reduce((sum, { passed }) => sum + passed, 0)).toBe(3);
    const starts = periods.map(({ at }) => new Date(at));
    if (step === "week") expect(starts.every((start) => start.getDay() === 1 && start.getHours() === 0)).toBe(true);
    if (step === "month") expect(starts.every((start) => start.getDate() === 1)).toBe(true);
  }
});

test("each day is there once, also where a day has 23 or 25 hours", () => {
  // Most places that change their clocks do it in two of these.
  const end = new Date(2026, 10, 20).getTime();
  for (let days = 0; days < 300; days += 75) {
    const of = new Days(() => 1);
    of.of(dayBefore(end, days + 80) + 1);
    const { periods } = of.periods(dayBefore(end, days) + 1);
    expect(periods.map(({ at }) => at)).toEqual(Array.from({ length: 81 }, (_, i) => dayBefore(end, days + 80 - i)));
  }
});

test("one sort: the median time of a day against what was expected, the highest peak, and its last runs with what is there of them", async () => {
  const expected = { processors: 2, memoryGiB: 4, ms: 12 * minute };
  const runs: Past[] = [
    { minutes: 10, memoryGiB: 3 },
    { minutes: 20, memoryGiB: 2 },
    { minutes: 90, memoryGiB: 5 },
    { minutes: 1, memoryGiB: 8, state: "failed" },
    { name: "another", minutes: 500 },
    { work: 50, minutes: 25, endedAt: ago(3) },
  ];
  const store = pastOf(...runs.map((run) => ({ ...run, expected })));
  store.update(4, { exitCode: 3, commitHash: "abcdef", branch: "main" });
  const history = await one(store, { hasLog: ({ id }) => id > 3 });
  expect(history.periods.at(-1)).toEqual({
    ...{ at: dayBefore(now, 0), runs: 4, failed: 1, ms: 20 * minute, expectedMs: 12 * minute, msOfWork: null },
    ...{ memoryGiB: 8, expectedMemoryGiB: 4 },
  });
  expect(history.periods.at(-4)).toMatchObject({ runs: 1, ms: 25 * minute, msOfWork: minute / 2 });
  expect(history.runs.map(({ id, hasLog }) => [id, hasLog])).toEqual([[6, true], [4, true], [3, false], [2, false], [1, false]]);
  expect(history.runs[1]).toMatchObject({ state: "failed", exitCode: 3, commit: "abcdef", branch: "main", ms: minute });
});

test("of a sort with many runs the last 50 are listed, and how many more there are is said", async () => {
  const { runs, moreRuns } = await one(pastOf(...Array.from({ length: 60 }, () => ({}))));
  expect({ first: runs[0]!.id, listed: runs.length, moreRuns }).toEqual({ first: 60, listed: 50, moreRuns: 10 });
});

/** The same store, and each piece that is read of it is told first. */
const watched = (store: Store, see: (what: "names" | "past", from: number, to: number) => void): HistoryWorld["store"] => ({
  lastId: () => store.lastId(),
  get: (id) => store.get(id),
  namesOf: (from, to) => (see("names", from, to), store.namesOf(from, to)),
  past: (from, to, filter) => (see("past", from, to), store.past(from, to, filter)),
});

test("the past is read in small pieces, and everything else goes on between them", async () => {
  const store = new Store(":memory:");
  makeUpHistory(store, 4 * pieceRuns, now);
  const steps: string[] = [];
  const slow = watched(store, (what, from, to) => {
    expect(to - from).toBeLessThan(pieceRuns);
    steps.push(what);
    Bun.sleepSync(5);
  });
  const history = open(slow, { rest: async () => void steps.push("rest") });
  await Promise.all([history.look(everything, () => true), history.look(everything, () => true)]);
  // Two questions come one after the other, and the names are read only once. A slow computer may rest more often.
  const pieces = steps.filter((step) => step !== "rest");
  expect(pieces).toEqual([...Array(4).fill("names"), ...Array(8).fill("past")]);
  expect(steps.filter((step, i) => step !== "rest" && i > 0 && steps[i - 1] !== "rest")).toEqual([]);
});

test("who doesn't want the answer any more stops the work, and the next question is answered", async () => {
  const store = new Store(":memory:");
  makeUpHistory(store, 4 * pieceRuns, now);
  let pieces = 0;
  const history = open(watched(store, (what) => void (what === "past" && pieces++)));
  const [given, next] = await Promise.all([history.look(everything, () => pieces < 1), history.look({ ...everything, days: 1 }, () => true)]);
  expect({ given, pieces, next: next?.type }).toEqual({ given: null, pieces: 5, next: "all" });
});
