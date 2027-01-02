import { describe, expect, test } from "bun:test";
import { overuse, schedule } from "../src/scheduler/schedule.ts";
import type { Cost, Decision, Question, RunId, RunningRun, WaitingRun } from "../src/scheduler/types.ts";
import { referee } from "./simulation/referee.ts";
import { fixedPlaces, ours } from "./simulation/rules.ts";
import { minutes, simulate, type Machine, type Outcome, type Plan } from "./simulation/simulator.ts";

const now = minutes(1000);

const cost = (given: Partial<Cost> = {}): Cost => ({ processors: 2, memoryGiB: 2, ms: minutes(10), ...given });

const waits = (id: RunId, given: Partial<WaitingRun> = {}): WaitingRun => ({
  id,
  kind: "ordinary",
  expected: cost(),
  askedAt: now,
  ...given,
});

/** It began 5 minutes ago and uses all the memory it is expected to. */
const runs = (id: RunId, given: Partial<RunningRun> = {}): RunningRun => ({
  id,
  kind: "ordinary",
  expected: cost(),
  startedAt: now - minutes(5),
  memoryGiB: given.expected?.memoryGiB ?? cost().memoryGiB,
  ...given,
});

/** 16 logical processors and 32 GiB free, unless it says otherwise. */
const ask = (given: Partial<Question>): Decision =>
  schedule({ now, computer: { processors: 16, freeMemoryGiB: 32 }, running: [], waiting: [], ...given });

const started = ({ start }: Decision) => start.map(({ run }) => run);
const order = (decision: Decision) => decision.waiting.map(({ run }) => run);
const why = (decision: Decision, id: RunId) => decision.waiting.find(({ run }) => run === id)!.reasons;

const computer: Machine = { processors: 16, memoryGiB: 64 };

/** It takes what is expected, unless it says otherwise. */
const plan = (id: RunId, at: number, given: Partial<Plan> = {}): Plan => {
  const expected = given.expected ?? cost();
  return { id, at: minutes(at), kind: "ordinary", expected, real: expected, ...given };
};

/** Small ones of 2 minutes, one each minute. */
const stream = (count: number, given: Partial<Plan> = {}) =>
  Array.from({ length: count }, (_, i) => plan(100 + i, i + 2, { expected: cost({ ms: minutes(2) }), ...given }));

const play = (plans: Plan[], machine = computer) => simulate(machine, plans, ours(referee()));
const ran = (outcome: Outcome, id: RunId) => outcome.runs.find((run) => run.id === id)!;
const startOf = (outcome: Outcome, id: RunId) => ran(outcome, id).startedAt / minutes(1);

describe("who may start", () => {
  test("With nothing running, the first one starts, however big it is", () => {
    const huge = cost({ processors: 64, memoryGiB: 500 });
    const decision = ask({ waiting: [waits(1, { expected: huge }), waits(2)] });
    expect(started(decision)).toEqual([1]);
    expect(decision.reservation).toMatchObject({ run: 2, start: now + minutes(10), waitsFor: [1] });
  });

  test("Processors are never promised twice, also when several start at the same moment", () => {
    const five = { expected: cost({ processors: 5 }) };
    const decision = ask({ running: [runs(9, five)], waiting: [1, 2, 3].map((id) => waits(id, five)) });
    expect(started(decision)).toEqual([1, 2]);
    expect(why(decision, 3)).toEqual([{ type: "processors", needs: 5, left: 1 }]);
  });

  test("Exactly all processors may be promised, also in fractions", () => {
    const tenth = { expected: cost({ processors: 1.6, memoryGiB: 0.1 }) };
    expect(started(ask({ waiting: Array.from({ length: 11 }, (_, i) => waits(i + 1, tenth)) }))).toHaveLength(10);
  });

  test("The others wait while a run uses many more processors than expected, until there is room", () => {
    // Nobody knew it, so it was taken for one of 4.
    const greedy = plan(1, 0, { expected: cost({ processors: 4 }), real: cost({ processors: 14 }) });
    const others = [2, 3, 4].map((id) => plan(id, 1, { expected: cost({ processors: 4 }) }));
    const outcome = play([greedy, ...others, plan(5, 1, { expected: cost({ ms: minutes(5) }) })]);
    expect(outcome.mostProcessorsWanted).toBe(16);
    // The one of 2 still fits beside it.
    expect([2, 3, 4, 5].map((id) => startOf(outcome, id))).toEqual([10, 10, 10, 1]);
  });

  test("A run that uses up to half as much again as expected holds nobody up, and above that all it uses counts", () => {
    expect([1, 5.9, 6, 6.1, 14].map((inUse) => overuse(4, inUse, 0))).toEqual([0, 0, 0, 6.1, 14]);
    const outcome = play([1, 2, 3, 4].map((id) => plan(id, id - 1, { expected: cost({ processors: 4 }), real: cost({ processors: 5.9 }) })));
    expect(outcome.runs.every(({ waitedMs }) => waitedMs === 0)).toBe(true);
  });

  test("A run that uses less than expected lets nobody else in", () => {
    for (const processors of [undefined, 0, 1]) {
      const running = [runs(9, { expected: cost({ processors: 12 }), ...(processors !== undefined && { processors }) })];
      const decision = ask({ running, waiting: [waits(1, { expected: cost({ processors: 5 }) })] });
      expect(why(decision, 1)).toEqual([{ type: "processors", needs: 5, left: 4 }]);
    }
  });

  test("With more in use than the computer has, nobody is told of fewer than none, and all is right once it has ended", () => {
    const running = [
      runs(8, { kind: "long", expected: cost({ processors: 4, ms: minutes(20) }), processors: 15 }),
      runs(9, { expected: cost({ processors: 8, ms: minutes(60) }) }),
    ];
    const waiting = [waits(1, { expected: cost({ processors: 8 }) }), waits(2, { kind: "long", expected: cost({ ms: minutes(1) }) })];
    const decision = ask({ running, waiting });
    expect(started(decision)).toEqual([]);
    expect(why(decision, 1)).toEqual([{ type: "processors", needs: 8, left: 0 }]);
    expect(why(decision, 2)).toEqual([{ type: "processors", needs: 2, left: 0 }, { type: "long-room" }]);
    expect(decision.reservation).toMatchObject({ run: 1, start: now + minutes(15), waitsFor: [8] });
    expect(decision.waiting.map(({ expectedStart }) => expectedStart)).toEqual([now + minutes(15), now + minutes(25)]);
  });

  test("Memory is never promised twice, also when several start at the same moment", () => {
    const ten = { expected: cost({ memoryGiB: 10 }) };
    const decision = ask({ waiting: [1, 2, 3, 4].map((id) => waits(id, ten)) });
    expect(started(decision)).toEqual([1, 2, 3]);
    expect(why(decision, 4)).toEqual([{ type: "memory", needsGiB: 10, leftGiB: 0 }]);
  });

  test("What a running one may still grow is kept for it", () => {
    const question = (memoryGiB: number) => ({
      running: [runs(9, { expected: cost({ memoryGiB: 20 }), memoryGiB })],
      waiting: [waits(1, { expected: cost({ memoryGiB: 15 }) })],
    });
    expect(why(ask(question(4)), 1)).toEqual([{ type: "memory", needsGiB: 15, leftGiB: 14 }]);
    expect(started(ask(question(5)))).toEqual([1]);
  });

  test("One that uses more memory than expected isn't expected to grow, and gives no room to others", () => {
    const running = [runs(9, { expected: cost({ memoryGiB: 2 }), memoryGiB: 20 })];
    const wants = (memoryGiB: number) => ask({ running, waiting: [waits(1, { expected: cost({ memoryGiB }) })] });
    expect(started(wants(30))).toEqual([1]);
    expect(why(wants(31), 1)).toEqual([{ type: "memory", needsGiB: 31, leftGiB: 30 }]);
  });

  test("With less than 1 GiB really free nothing new starts, even with nothing running", () => {
    const decision = ask({ computer: { processors: 16, freeMemoryGiB: 0.9 }, waiting: [waits(1)] });
    expect(decision).toEqual({
      start: [],
      reservation: null,
      waiting: [{ run: 1, place: 1, reasons: [{ type: "low-memory", freeGiB: 0.9 }], expectedStart: null }],
    });
    expect(started(ask({ computer: { processors: 16, freeMemoryGiB: 1 }, waiting: [waits(1)] }))).toEqual([1]);
  });

  test.each(["paused", "beginning"] as const)("While the queue is %s nothing starts, and everyone is told", (hold) => {
    const decision = ask({ hold, waiting: [waits(1), waits(2, { movedToFrontAt: now })] });
    expect(started(decision)).toEqual([]);
    expect(order(decision)).toEqual([2, 1]);
    expect(why(decision, 1)).toEqual([{ type: hold }]);
  });

  test("Long runs leave room for an ordinary one", () => {
    const long = (processors: number, memoryGiB = 2) => ({ kind: "long" as const, expected: cost({ processors, memoryGiB }) });
    const beside = (processors: number, memoryGiB?: number) =>
      ask({ running: [runs(9, long(6))], waiting: [waits(1, long(processors, memoryGiB))] });
    expect(started(beside(6))).toEqual([1]);
    expect(why(beside(7), 1)).toEqual([{ type: "long-room" }]);
    expect(started(beside(1, 24))).toEqual([1]);
    expect(why(beside(1, 25), 1)).toEqual([{ type: "long-room" }]);
    // The first long one may take all there is.
    expect(started(ask({ running: [runs(9)], waiting: [waits(1, long(14))] }))).toEqual([1]);
  });

  test("The room that long runs leave may be in use by ordinary ones", () => {
    const long = { kind: "long" as const, expected: cost({ processors: 6, memoryGiB: 10 }) };
    const ordinary = runs(8, { expected: cost({ processors: 4, memoryGiB: 10 }) });
    const question = { running: [runs(9, long), ordinary], waiting: [waits(1, long)] };
    // 12 GiB are left now, and 22 if only the long one ran.
    expect(started(ask({ ...question, computer: { processors: 16, freeMemoryGiB: 14 } }))).toEqual([1]);
    expect(why(ask({ ...question, computer: { processors: 15, freeMemoryGiB: 14 } }), 1)).toEqual([
      { type: "processors", needs: 6, left: 5 },
      { type: "long-room" },
    ]);
  });

  test("Alone means that nothing else runs", () => {
    const alone = waits(1, { kind: "alone" });
    const behind = ask({ running: [runs(8), runs(9)], waiting: [alone] });
    expect(why(behind, 1)).toEqual([{ type: "wants-alone", running: 2 }]);
    const beside = ask({ running: [runs(9, { kind: "alone" })], waiting: [waits(1)] });
    expect(why(beside, 1)).toEqual([{ type: "alone-runs", run: 9 }]);
    expect(started(ask({ waiting: [alone, waits(2)] }))).toEqual([1]);
  });
});

describe("who goes first", () => {
  /** Nobody fits, so that all are in the order of the queue. */
  const full = [runs(9, { expected: cost({ processors: 16 }) })];

  test("Moved ones come first, then those alone as they came, then the rest: short ones first, and all rise", () => {
    const waiting = [
      waits(1, { askedAt: now - minutes(10), expected: cost({ ms: minutes(60) }) }),
      waits(2, { askedAt: now - minutes(10), expected: cost({ ms: minutes(2) }) }),
      waits(3, { askedAt: now - minutes(500), expected: cost({ ms: minutes(60) }) }),
      waits(4, { askedAt: now - minutes(1), kind: "alone" }),
      waits(5, { askedAt: now - minutes(2), kind: "alone" }),
      waits(6, { movedToFrontAt: now - minutes(2) }),
      waits(7, { movedToFrontAt: now - minutes(1) }),
    ];
    const decision = ask({ running: full, waiting });
    expect(order(decision)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(decision.waiting.map(({ place }) => place)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("Runs that are equal go as they came", () => {
    const same = [waits(3, { askedAt: now + 5 }), waits(2, { askedAt: now }), waits(1, { askedAt: now })];
    expect(order(ask({ running: full, waiting: same }))).toEqual([1, 2, 3]);
  });

  test("A run that a person moved to the front is next", () => {
    const long = cost({ processors: 16, ms: minutes(60) });
    const plans = [
      plan(1, 0, { expected: long }),
      plan(2, 1, { kind: "alone" }),
      ...stream(20, { expected: cost({ processors: 16, ms: minutes(2) }) }),
      plan(3, 5, { expected: long, moved: minutes(50) }),
    ];
    const outcome = play(plans);
    expect(startOf(outcome, 3)).toBe(60);
    expect(startOf(outcome, 2)).toBe(120);
  });

  test("Two that are alone go one after the other", () => {
    const outcome = play([plan(1, 0), plan(2, 1, { kind: "alone" }), plan(3, 2, { kind: "alone" }), plan(4, 3)]);
    expect([2, 3, 4].map((id) => startOf(outcome, id))).toEqual([10, 20, 30]);
  });
});

describe("the reserved start", () => {
  const sixteen = { expected: cost({ processors: 16 }) };

  test("Others pass only if they fit and are expected to end before it", () => {
    const decision = ask({
      running: [runs(9, { expected: cost({ processors: 10 }) })],
      waiting: [
        waits(1, { ...sixteen, movedToFrontAt: now }),
        waits(2, { expected: cost({ ms: minutes(5) }) }),
        waits(3, { expected: cost({ ms: minutes(5) + 1 }) }),
        waits(4, { expected: cost({ ms: minutes(1), processors: 7 }) }),
      ],
    });
    const start = now + minutes(5);
    expect(decision.reservation).toEqual({ run: 1, since: now, start, waitsFor: [9] });
    expect(decision.start).toEqual([{ run: 2, passed: true }]);
    expect(why(decision, 3)).toEqual([{ type: "reserved", run: 1, start }]);
    expect(why(decision, 4)).toEqual([{ type: "processors", needs: 7, left: 4 }]);
  });

  test("It is when enough have ended, not all", () => {
    const eight = (ms: number) => ({ expected: cost({ processors: 5, ms }) });
    const running = [runs(7, eight(minutes(65))), runs(8, eight(minutes(8))), runs(9, eight(minutes(20)))];
    const decision = ask({ running, waiting: [waits(1, { expected: cost({ processors: 11 }) })] });
    expect(decision.reservation).toMatchObject({ start: now + minutes(15), waitsFor: [8, 9] });
  });

  test("The standstill: short ones pass one that is alone behind a long one, and it starts when that ends", () => {
    const plans = [
      plan(1, 0, { kind: "long", expected: cost({ processors: 4, ms: minutes(120) }) }),
      plan(2, 1, { kind: "alone", expected: cost({ ms: minutes(5) }) }),
      ...stream(130),
    ];
    const outcome = play(plans);
    expect(startOf(outcome, 2)).toBe(120);
    const short = outcome.runs.filter(({ id }) => id >= 100);
    // The last that is expected to end in time comes after 118 minutes.
    expect(short.filter(({ at }) => at <= minutes(118)).every(({ waitedMs }) => waitedMs === 0)).toBe(true);
    expect(short.filter(({ at }) => at > minutes(118)).every(({ startedAt }) => startedAt >= minutes(125))).toBe(true);
  });

  test("A big run isn't passed for ever by small ones, even when all take three times as long as expected", () => {
    const small = { expected: cost({ processors: 4, ms: minutes(2) }), real: cost({ processors: 4, ms: minutes(6) }) };
    const big = { expected: cost({ processors: 16 }), real: cost({ processors: 16, ms: minutes(30) }) };
    const first = { expected: cost({ processors: 4, ms: minutes(20) }), real: cost({ processors: 4, ms: minutes(60) }) };
    const outcome = play([plan(1, 0, first), plan(2, 1, big), ...stream(120, small)]);
    // The one that was in its way ends after 60 minutes. Those that passed may still need their 6.
    expect(startOf(outcome, 2)).toBeGreaterThanOrEqual(60);
    expect(startOf(outcome, 2)).toBeLessThanOrEqual(66);
  });

  test("One that takes much longer than expected doesn't stop the short ones", () => {
    // Nobody knew it, so it was taken for one of 10 minutes.
    const long = { expected: cost({ ms: minutes(10) }), real: cost({ ms: minutes(120) }) };
    const outcome = play([plan(1, 0, long), plan(2, 1, { kind: "alone" }), ...stream(110)]);
    const waited = outcome.runs.filter(({ id, at }) => id >= 100 && at < minutes(110)).map(({ waitedMs }) => waitedMs);
    expect(Math.max(...waited)).toBeLessThanOrEqual(minutes(3));
    expect(startOf(outcome, 2)).toBeLessThanOrEqual(122);
  });

  /** A long one of 4, one of 8 for 30 minutes, and one of 12 that waits for both or only for the second. */
  const beside = (swing: NonNullable<Plan["swing"]>) => [
    plan(1, 0, { expected: cost({ processors: 4, ms: minutes(180) }), swing }),
    plan(2, 0, { expected: cost({ processors: 8, ms: minutes(30) }) }),
    plan(3, 1, { expected: cost({ processors: 12 }) }),
    ...stream(100),
  ];

  test("It doesn't jump back and forth when a run uses about half as much again as expected", () => {
    const starts: number[] = [];
    const swing = { everyMs: 20_000, factors: [1.4, 1.55, 1.45, 1.6, 1.5] };
    simulate(computer, beside(swing), ours(({ now }, { reservation }) => {
      if (now < minutes(180) && reservation?.run === 3 && reservation.start !== starts.at(-1)) starts.push(reservation.start);
    }));
    expect(starts.map((start) => start / minutes(1))).toEqual([30, 180]);
  });

  test("Nobody is passed for ever while the use of another run goes up and down", () => {
    for (const everyMs of [minutes(0.5), minutes(3), minutes(20)]) {
      const outcome = play(beside({ everyMs, factors: [1, 3] }));
      expect(startOf(outcome, 3)).toBeGreaterThanOrEqual(30);
      // At the worst when the one that goes up and down has ended.
      expect(startOf(outcome, 3)).toBeLessThanOrEqual(182);
    }
  });

  test("Those that passed never move it later, however long they take", () => {
    const question = (passed: boolean) => ({
      // The one that it waited for has ended. This one was to end after 2 minutes.
      running: [runs(8, { expected: cost({ ms: minutes(2) }), passed })],
      waiting: [waits(1, { ...sixteen, reservedAt: now - minutes(20) }), waits(2, { expected: cost({ ms: minutes(1) }) })],
    });
    const decision = ask(question(true));
    expect(decision.reservation).toEqual({ run: 1, since: now - minutes(20), start: now, waitsFor: [] });
    expect(started(decision)).toEqual([]);
    expect(why(decision, 2)).toEqual([{ type: "reserved", run: 1, start: now }]);
    // It was in the way from the beginning, so it may.
    expect(started(ask(question(false)))).toEqual([2]);
  });

  test("It moves later when other programs take the memory, so that short ones still pass", () => {
    const waiting = [
      waits(1, { expected: cost({ memoryGiB: 20 }), reservedAt: now - minutes(1) }),
      waits(2, { expected: cost({ memoryGiB: 1, ms: minutes(30) }) }),
    ];
    const running = [
      runs(8, { expected: cost({ memoryGiB: 10 }) }),
      runs(9, { expected: cost({ memoryGiB: 10, ms: minutes(120) }) }),
    ];
    const free = (freeMemoryGiB: number) => ask({ computer: { processors: 16, freeMemoryGiB }, running, waiting });
    expect(free(12).reservation).toMatchObject({ start: now + minutes(5), waitsFor: [8] });
    expect(started(free(12))).toEqual([]);
    expect(free(11).reservation).toMatchObject({ start: now + minutes(115), waitsFor: [8, 9] });
    expect(started(free(11))).toEqual([2]);
  });

  test("Who has it keeps it, though another has become more urgent", () => {
    const running = [runs(9, { expected: cost({ processors: 12 }) })];
    const urgent = waits(2, { ...sixteen, askedAt: now - minutes(500) });
    const waiting = [waits(1, { ...sixteen, reservedAt: now - 1 }), urgent];
    expect(ask({ running, waiting }).reservation?.run).toBe(1);
  });

  test("One that is alone or moved takes it over, and then it goes back", () => {
    const had = waits(1, { ...sixteen, reservedAt: now - minutes(1) });
    const urgent = waits(2, { ...sixteen, askedAt: now - minutes(500) });
    const running = [runs(9)];
    for (const first of [waits(3, { kind: "alone" }), waits(3, { ...sixteen, movedToFrontAt: now })]) {
      const decision = ask({ running, waiting: [urgent, had, first] });
      expect(decision.reservation?.run).toBe(3);
      expect(order(decision)).toEqual([3, 1, 2]);
    }
    expect(ask({ running, waiting: [urgent, had] }).reservation?.run).toBe(1);
  });

  test("A long one that waits for another long one has it too, and short ones use the room that is left", () => {
    const long = { kind: "long" as const, expected: cost({ processors: 7, ms: minutes(120) }) };
    const outcome = play([plan(1, 0, long), plan(2, 1, long), ...stream(100)]);
    expect(startOf(outcome, 2)).toBe(120);
    expect(outcome.runs.filter(({ id }) => id >= 100).every(({ waitedMs }) => waitedMs === 0)).toBe(true);
  });
});

describe("what is told", () => {
  test("The expected starts are those that come true when all goes as expected", () => {
    const plans = [
      plan(1, 0, { expected: cost({ processors: 10, ms: minutes(30) }) }),
      plan(2, 0, { expected: cost({ processors: 5, ms: minutes(7) }) }),
      plan(3, 1, { kind: "alone", expected: cost({ ms: minutes(4) }) }),
      plan(4, 1, { expected: cost({ processors: 5, ms: minutes(6) }) }),
      plan(5, 1, { expected: cost({ processors: 12, ms: minutes(9) }) }),
      plan(6, 1, { expected: cost({ processors: 8, ms: minutes(50) }) }),
    ];
    let told: Decision["waiting"] = [];
    const outcome = simulate(computer, plans, ours(({ now }, decision) => {
      if (now === minutes(1)) told = decision.waiting;
    }));
    expect(told.map(({ run }) => run)).toEqual([3, 4, 5, 6]);
    expect(told.map(({ expectedStart }) => expectedStart)).toEqual(told.map(({ run }) => ran(outcome, run).startedAt));
    expect(told.map(({ expectedStart }) => expectedStart! / minutes(1))).toEqual([30, 7, 34, 43]);
  });

  test("Numbers that make no sense stop nobody for ever", () => {
    for (const bad of [NaN, Infinity, -1, 0]) {
      const nonsense = { processors: bad, memoryGiB: bad, ms: bad };
      const waiting = [waits(1, { expected: nonsense }), waits(2), waits(2), waits(3, { expected: nonsense })];
      expect(started(ask({ waiting })).length).toBeGreaterThan(0);
      ask({ running: [runs(9, { expected: nonsense })], waiting });
    }
  });

  test("A queue of 1000 is answered quickly", () => {
    const waiting = Array.from({ length: 1000 }, (_, i) =>
      waits(i + 1, { expected: cost({ processors: 1 + (i % 9), ms: minutes(1 + (i % 25)) }), askedAt: now - i * 1000 }),
    );
    const question = { running: [runs(-1)], waiting };
    const times = Array.from({ length: 10 }, () => {
      const before = performance.now();
      expect(ask(question).waiting.every(({ expectedStart }) => expectedStart! > now)).toBe(true);
      return performance.now() - before;
    });
    // It takes about 10 ms. The fastest counts, as the computer may be busy.
    expect(Math.min(...times)).toBeLessThan(200);
  });
});

describe("the simulator", () => {
  test("When more processors are wanted than there are, all take longer", () => {
    const both = [plan(1, 0, { expected: cost({ processors: 16 }) }), plan(2, 0, { expected: cost({ processors: 16 }) })];
    const outcome = simulate(computer, both, ({ waiting }) => waiting.map(({ id }) => id));
    expect(outcome.runs.map(({ endedAt }) => endedAt)).toEqual([minutes(20), minutes(20)]);
    expect(outcome.processorsUsed).toBeCloseTo(1);
  });

  test("A rule under which somebody never starts is found out", () => {
    expect(() => simulate(computer, [plan(1, 0)], () => [])).toThrow("It stands still: 1 never start");
  });

  test("The older rule has 4 places here, one of them for long ones, and holds them for one that is alone", () => {
    const by = (plans: Plan[]) => simulate(computer, plans, fixedPlaces());
    const five = by([1, 2, 3, 4, 5].map((id) => plan(id, 0)));
    expect(five.runs.map(({ waitedMs }) => waitedMs / minutes(1))).toEqual([0, 0, 0, 0, 10]);

    const long = by([plan(1, 0, { kind: "long" }), plan(2, 0, { kind: "long" }), plan(3, 0)]);
    expect([1, 2, 3].map((id) => startOf(long, id))).toEqual([0, 10, 0]);

    // While the first place is taken by another, the rest stay usable. Then they are held until all are free.
    const alone = by([
      plan(1, 0),
      plan(2, 1, { kind: "alone" }),
      plan(3, 2),
      plan(4, 11),
      plan(5, 11, { kind: "alone" }),
    ]);
    expect([2, 3, 4, 5].map((id) => startOf(alone, id))).toEqual([12, 2, 32, 22]);
  });
});
