// The places of the older queue, as one more rule of the scheduler. The files themselves: `service/bridge.test.ts`.

import { expect, test } from "bun:test";
import { schedule } from "../src/scheduler/schedule.ts";
import type { Kind, Places, Question, RunningRun, WaitingRun } from "../src/scheduler/types.ts";
import { Random } from "./simulation/random.ts";

const minute = 60_000;
const now = 1_000 * minute;
const small = (minutes = 10) => ({ processors: 1, memoryGiB: 1, ms: minutes * minute });
const runs = (id: number, place: number | null, kind: Kind = "ordinary"): RunningRun => ({
  id, kind, expected: small(), startedAt: now, memoryGiB: 1, place,
});
const waits = (id: number, kind: Kind = "ordinary", minutes = 10): WaitingRun => ({ id, kind, expected: small(minutes), askedAt: now });
const ask = (running: RunningRun[], waiting: WaitingRun[], places: Partial<Places> = {}) =>
  schedule({
    now,
    computer: { processors: 64, freeMemoryGiB: 256 },
    running,
    waiting,
    places: { count: 3, othersWantAll: null, trouble: null, ...places },
  });

test("no more start than there are places, and ordinary ones take the last ones first", () => {
  const { start, waiting } = ask([runs(-2, 2)], [waits(1), waits(2), waits(3)]);
  expect(start).toEqual([{ run: 1, passed: false, place: 3 }, { run: 2, passed: false, place: 1 }]);
  expect(waiting).toMatchObject([{ run: 3, reasons: [{ type: "places", count: 3 }], expectedStart: now + 10 * minute }]);
});

test("one that runs without a place counts too", () => {
  expect(ask([runs(1, null), runs(2, null), runs(3, null)], [waits(4)]).start).toEqual([]);
});

test("a long one that waits for the first place has the reservation: who passes has to end before", () => {
  const { start, reservation, waiting } = ask([runs(-1, 1)], [waits(1, "long"), waits(2, "ordinary", 20), waits(3, "ordinary", 5)]);
  expect(reservation).toMatchObject({ run: 1, start: now + 10 * minute, waitsFor: [-1] });
  expect(start).toEqual([{ run: 3, passed: true, place: 3 }]);
  expect(waiting.map(({ reasons }) => reasons[0]!.type)).toEqual(["first-place", "reserved"]);
});

test("without the bridge the decision is the same as if there were no places", () => {
  const question = { now, computer: { processors: 8, freeMemoryGiB: 64 }, running: [], waiting: [waits(1), waits(2, "long")] };
  expect(schedule({ ...question, places: null })).toEqual(schedule(question));
  expect(schedule(question).start[0]).toEqual({ run: 1, passed: false });
});

test("in 3000 random queues it always answers, keeps to the places, and gives each that waits a reason and a start", () => {
  for (let seed = 1; seed <= 3_000; seed++) {
    const random = new Random(seed);
    const chance = (share: number) => random.next() < share;
    const count = 1 + Math.floor(random.next() * 4);
    const kindOf = (): Kind => (chance(0.6) ? "ordinary" : chance(0.5) ? "long" : "alone");
    const running: RunningRun[] = [];
    for (let place = 1; place <= count; place++) if (chance(0.5)) running.push(runs(-place, place));
    for (let i = 0; i < 3; i++) if (chance(0.15)) running.push(runs(100 + i, null));
    const waiting = Array.from({ length: Math.floor(random.next() * 6) }, (_, i) => waits(i + 1, kindOf(), 1 + random.next() * 30));
    const question: Question = {
      now,
      computer: { processors: 8, freeMemoryGiB: 20 },
      running,
      waiting,
      places: { count, othersWantAll: chance(0.3) ? { isSecondFree: chance(0.5) } : null, trouble: null },
    };
    const decision = schedule(question);
    const taken = [...running.map(({ place }) => place), ...decision.start.map(({ place }) => place)].filter(Boolean);
    const isRight =
      new Set(taken).size === taken.length &&
      (decision.start.length === 0 || running.length + decision.start.length <= count) &&
      decision.start.length + decision.waiting.length === waiting.length &&
      decision.waiting.every(({ reasons, expectedStart }) => reasons.length > 0 && expectedStart! >= now);
    if (!isRight) throw new Error(`Seed ${seed}: ${JSON.stringify({ question, decision })}`);
  }
});
