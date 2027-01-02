import { expect, test } from "bun:test";
import { defaultConfig } from "../../src/config.ts";
import { learnedCosts, ordinaryCosts } from "../../src/service/costs.ts";
import { Store } from "../../src/service/database.ts";
import type { RunnerMessage, ServiceMessage, TurnRequest } from "../../src/service/protocol.ts";
import { Turns, type Runner } from "../../src/service/turns.ts";
import { addPast } from "./past.ts";
import { request } from "./request.ts";

/** A service without network, with a clock and processes that the test moves. The computer has room for two. */
function makeDesk() {
  const store = new Store(":memory:");
  const desk = {
    store,
    config: defaultConfig,
    costs: ordinaryCosts(defaultConfig),
    time: 1_000_000,
    now: () => desk.time,
    computer: () => ({ processors: 8, freeMemoryGiB: 64 }),
    /** Process ids that ended. */
    gone: new Set<number>(),
    lives: ({ pid }: { pid: number }) => !desk.gone.has(pid),
    /** Runs whose processes don't want to end. */
    stubborn: new Set<number>(),
    cleaned: [] as number[],
    endLeftovers(run: number) {
      desk.cleaned.push(run);
      return !desk.stubborn.has(run);
    },
    log: () => {},
    row: (name: string) => store.find(name)!,
    turns: null as unknown as Turns,
    /** The service ends in any way, and another one begins with the same database. */
    restart() {
      desk.turns.stop();
      desk.turns = new Turns(desk);
    },
  };
  desk.turns = new Turns(desk);
  return desk;
}
type TestDesk = ReturnType<typeof makeDesk>;

/** A runner as the service sees it. Its name is its key. */
function makeRunner(desk: TestDesk, name: string, pid: number, given: Partial<TurnRequest> = {}) {
  const ask: Extract<RunnerMessage, { type: "ask" }> = {
    type: "ask",
    key: name,
    request: request({ name, ...given }),
    process: { pid, started: "then" },
    askedAt: desk.now(),
    id: null,
    grantedAt: null,
  };
  let connection: Runner;
  const runner = {
    ask,
    heard: [] as ServiceMessage[],
    last: () => runner.heard.at(-1)!,
    grants: () => runner.heard.filter(({ type }) => type === "granted").length,
    /** `deaf`: the connection breaks before anything arrives. */
    connect(how: "well" | "deaf" = "well") {
      connection = { send: (message) => void (how === "well" && runner.hear(message)) };
      return (runner.id = desk.turns.ask(connection, ask));
    },
    id: 0,
    hear(message: ServiceMessage) {
      runner.heard.push(message);
      if (message.type !== "ended") ask.id = message.id;
      if (message.type === "granted") ask.grantedAt ??= message.grantedAt;
    },
    connection: () => connection,
    disconnect: (which = connection) => desk.turns.disconnected(which, runner.id),
    end: (result: "passed" | "failed" | "stopped" = "passed", exitCode: number | null = 0) =>
      desk.turns.end(connection, runner.id, { result, exitCode }),
  };
  return runner;
}

type Runs = ReturnType<typeof makeRunner>;

test("nothing is granted at the beginning, and then the first ones are", () => {
  const desk = makeDesk();
  const [a, b, c] = [1, 2, 3].map((pid) => makeRunner(desk, `run ${pid}`, pid)) as [Runs, Runs, Runs];
  for (const runner of [a, b, c]) runner.connect();
  expect(a.last()).toMatchObject({ type: "waiting", id: 1, place: 1, reasons: [{ type: "beginning" }] });
  desk.turns.begin();
  expect([a, b, c].map((runner) => runner.last().type)).toEqual(["granted", "granted", "waiting"]);
  a.end();
  expect(a.last()).toEqual({ type: "ended", id: 1 });
  expect(c.last().type).toBe("granted");
});

test("while a person has paused the queue nobody is granted anything, what runs goes on, and the next service keeps it", () => {
  const desk = Object.assign(makeDesk(), { kept: null as number | null });
  const pause = { read: () => desk.kept, write: (since: number | null) => void (desk.kept = since) };
  Object.assign(desk, { pause });
  desk.restart();
  desk.turns.begin();
  const [a, b] = [makeRunner(desk, "a", 1), makeRunner(desk, "b", 2)];
  a.connect();
  desk.turns.pause(true);
  b.connect();
  expect(b.last()).toMatchObject({ type: "waiting", reasons: [{ type: "paused" }] });
  a.end();
  expect(desk.turns.view()).toMatchObject({ pausedSince: desk.time, running: [] });
  desk.restart();
  b.connect();
  desk.turns.begin();
  expect([b.grants(), desk.turns.view().pausedSince]).toEqual([0, desk.time]);
  desk.turns.pause(false);
  expect([b.grants(), desk.turns.view().pausedSince, desk.kept]).toEqual([1, null, null]);
});

test("the last one that a person moved to the front goes next, also if two are moved at the same moment", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const [a, b, c, d] = ["a", "b", "c", "d"].map((name, i) => makeRunner(desk, name, i + 1)) as [Runs, Runs, Runs, Runs];
  for (const runner of [a, b, c, d]) runner.connect();
  expect([c, d].map((runner) => desk.turns.moveToFront(runner.id))).toEqual([true, true]);
  expect(desk.turns.view().waiting.map(({ id }) => id)).toEqual([d.id, c.id]);
  expect(desk.turns.moveToFront(a.id)).toBe(false);
  a.end();
  expect([d.grants(), c.grants()]).toEqual([1, 0]);
});

test("one that is asked to stop keeps its turn until its runner has ended it, and hears it again after a new connection", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  a.connect("deaf");
  expect(desk.turns.askToStop(a.id)).toBe(true);
  a.disconnect();
  a.connect();
  expect(a.heard.map(({ type }) => type)).toEqual(["granted", "stop"]);
  expect([desk.row("a").state, desk.turns.view().running[0]!.stoppingSince]).toEqual(["running", desk.time]);
  a.end("stopped", 143);
  expect([desk.row("a").state, desk.turns.askToStop(a.id)]).toEqual(["stopped", false]);
});

test("a turn is in the database before its runner hears of it, and starts at the scheduler's now", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  let stateWhenHeard;
  a.hear = () => (stateWhenHeard = desk.row("a").state);
  a.connect();
  expect(stateWhenHeard as unknown).toBe("running");
  expect(desk.row("a").startedAt).toBe(desk.time);
});

test("a grant that can't be written down isn't given", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  const { together } = desk.store;
  desk.store.together = () => {
    throw new Error("disk full");
  };
  expect(() => a.connect()).toThrow("disk full");
  expect({ heard: a.heard, state: desk.row("a").state }).toEqual({ heard: [], state: "waiting" });
  desk.store.together = together;
  desk.turns.schedule();
  expect(a.grants()).toBe(1);
});

test("a runner that missed its grant asks again and gets the same turn, not another one", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  a.connect("deaf");
  a.disconnect();
  expect(a.heard).toEqual([]);
  desk.time += 5_000;
  a.connect();
  expect(a.heard).toEqual([{ type: "granted", id: 1, grantedAt: 1_000_000 }]);
  expect(desk.turns.count("running")).toBe(1);
});

test("a runner that missed its grant gets the same turn from the next service too, even while that begins", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  a.connect("deaf");
  desk.restart();
  a.connect();
  expect(a.heard).toEqual([{ type: "granted", id: 1, grantedAt: 1_000_000 }]);
});

test("a new service counts the runs that go on, and keeps the places of those that wait", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const runners = [1, 2, 3, 4].map((pid) => makeRunner(desk, `run ${pid}`, pid));
  for (const runner of runners) {
    runner.connect();
    desk.time += 1_000;
  }
  desk.restart();
  // In another order, and the second runner hasn't come back yet.
  for (const i of [3, 2, 0]) runners[i]!.connect();
  desk.turns.begin();
  expect(desk.turns.view().running.map(({ id, startedAt }) => [id, startedAt])).toEqual([
    [1, 1_000_000],
    [2, 1_001_000],
  ]);
  expect(desk.turns.view().waiting.map(({ id, place }) => [id, place])).toEqual([
    [3, 1],
    [4, 2],
  ]);
  expect(runners.map((runner) => runner.grants())).toEqual([2, 1, 0, 0]);
});

test("a new service goes on with the reservation, who passed it, and who was moved to the front", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const long = makeRunner(desk, "long", 1, { kind: "long" });
  const alone = makeRunner(desk, "alone", 2, { kind: "alone" });
  long.connect();
  alone.connect();
  expect(desk.row("alone").reservedAt).toBe(desk.time);
  const since = desk.time;
  desk.time += 60_000;
  desk.turns.schedule();
  desk.restart();
  alone.connect();
  desk.turns.schedule();
  // It isn't taken away while nothing may start, nor set anew after.
  expect(desk.row("alone").reservedAt).toBe(since);
  desk.turns.begin();
  expect(desk.row("alone").reservedAt).toBe(since);

  // It started a minute ago and counts 10: a run that is expected to end before it passes.
  desk.costs = () => ({ processors: 1, memoryGiB: 1, ms: 60_000 });
  desk.restart();
  for (const runner of [long, alone]) runner.connect();
  desk.turns.begin();
  const quick = makeRunner(desk, "quick", 3);
  quick.connect();
  expect({ type: quick.last().type, passed: desk.row("quick").passed }).toEqual({ type: "granted", passed: 1 });
});

test("a closed connection alone frees nothing, and a runner that is gone frees its turn", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const [a, b, c] = [1, 2, 3].map((pid) => makeRunner(desk, `run ${pid}`, pid)) as [Runs, Runs, Runs];
  for (const runner of [a, b, c]) runner.connect();
  a.disconnect();
  desk.turns.check();
  expect(c.last().type).toBe("waiting");
  desk.gone.add(1);
  desk.time += 2_000;
  desk.turns.check();
  expect(desk.row("run 1")).toMatchObject({ state: "lost", endedAt: desk.time });
  expect(c.last().type).toBe("granted");
});

test("one that waits and isn't connected gets no turn, and keeps its place for when it is back", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const [a, b, c, d] = [1, 2, 3, 4].map((pid) => makeRunner(desk, `run ${pid}`, pid)) as [Runs, Runs, Runs, Runs];
  for (const runner of [a, b, c, d]) {
    runner.connect();
    desk.time += 1_000;
  }
  c.disconnect();
  expect(desk.turns.view().waiting.map(({ id, place }) => [id, place])).toEqual([
    [4, 1],
    [3, null],
  ]);
  c.connect();
  expect(desk.turns.view().waiting.map(({ id }) => id)).toEqual([3, 4]);
  c.disconnect();
  a.end();
  expect([c.grants(), d.grants()]).toEqual([0, 1]);
});

test("the end of an older connection means nothing once the runner has a new one", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  a.connect();
  const old = a.connection();
  a.connect();
  desk.gone.add(1);
  a.disconnect(old);
  desk.turns.check();
  expect(desk.row("a").state).toBe("running");
});

test("an end that is told twice counts once, also if the next service hears the second", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  a.connect();
  a.end("failed", 3);
  desk.time += 1_000;
  a.end("passed", 0);
  expect(a.heard.slice(1)).toEqual([
    { type: "ended", id: 1 },
    { type: "ended", id: 1 },
  ]);
  desk.restart();
  a.connect();
  a.end("passed", 0);
  expect(a.last()).toEqual({ type: "ended", id: 1 });
  expect(desk.row("a")).toMatchObject({ state: "failed", exitCode: 3, endedAt: 1_000_000 });
});

test("one that gives up while it waits is stopped, and never gets a turn", () => {
  const desk = makeDesk();
  const a = makeRunner(desk, "a", 1);
  a.connect();
  a.end("passed", 0);
  desk.turns.begin();
  expect({ grants: a.grants(), state: desk.row("a").state }).toEqual({ grants: 0, state: "stopped" });
});

test("a run that the database doesn't know goes on with its number, and isn't granted again", () => {
  const desk = makeDesk();
  const a = makeRunner(desk, "a", 1);
  Object.assign(a.ask, { id: 42, grantedAt: 900_000, askedAt: 800_000 });
  a.connect();
  expect(desk.row("a")).toMatchObject({ id: 42, state: "running", startedAt: 900_000, askedAt: 800_000 });
  expect(a.heard).toEqual([{ type: "granted", id: 42, grantedAt: 900_000 }]);
});

test("a run that was wrongly taken for lost goes on when its runner comes back", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  a.connect();
  desk.gone.add(1);
  a.disconnect();
  expect(desk.row("a").state).toBe("lost");
  desk.gone.delete(1);
  a.connect();
  expect(desk.row("a")).toMatchObject({ state: "running", startedAt: 1_000_000, endedAt: null });
  expect(desk.turns.count("running")).toBe(1);
});

test("what a lost run left behind is ended before its turn is freed, but never for a hold or one that waited", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  const hold = makeRunner(desk, "hold", 2, { hold: true });
  const waiting = makeRunner(desk, "waiting", 3);
  for (const runner of [a, hold, waiting]) runner.connect();
  for (const pid of [1, 2, 3]) desk.gone.add(pid);
  desk.stubborn.add(1);
  for (const runner of [waiting, a, hold]) runner.disconnect();
  expect([desk.row("a").state, desk.row("hold").state, desk.row("waiting").state]).toEqual(["running", "lost", "lost"]);
  desk.stubborn.clear();
  desk.turns.check();
  expect(desk.row("a").state).toBe("lost");
  expect(new Set(desk.cleaned)).toEqual(new Set([1]));
});

test("any run can be asked for, whatever became of it", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const [a, b, c] = [1, 2, 3].map((pid) => makeRunner(desk, `run ${pid}`, pid, { hold: pid === 2 })) as [Runs, Runs, Runs];
  for (const runner of [a, b, c]) runner.connect();
  const runner = (pid: number) => ({ pid, started: "then" });
  expect(desk.turns.one(1)).toMatchObject({ state: "running", id: 1, hold: false, startedAt: desk.time, runner: runner(1) });
  expect(desk.turns.one(3)).toMatchObject({ state: "waiting", place: 1, reasons: [{ type: "processors" }] });
  desk.time += 5_000;
  a.end("failed", 300);
  desk.gone.add(2);
  b.disconnect();
  // Also by the next service.
  desk.restart();
  expect(desk.turns.one(1)).toMatchObject({ state: "failed", exitCode: 300, endedAt: desk.time, runner: runner(1) });
  expect(desk.turns.one(2)).toMatchObject({ state: "lost", exitCode: null, hold: true });
  expect(desk.turns.one(4)).toBeNull();
});

test("a run is expected to end as the scheduler reckons it", () => {
  const desk = makeDesk();
  desk.turns.begin();
  makeRunner(desk, "a", 1).connect();
  const beganAt = desk.time;
  const expectedMs = 10 * 60_000;
  const [run] = desk.turns.view().running;
  expect(run!.expectedEnd).toBe(beganAt + expectedMs);
  desk.time += 2 * expectedMs;
  expect(desk.turns.view().running[0]!.expectedEnd).toBe(desk.time + expectedMs / 2);
});

test("what a run uses is kept with it, with the highest memory", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const a = makeRunner(desk, "a", 1);
  a.connect();
  for (const [memoryGiB, processorSeconds] of [[3, 2], [5, 4], [1, 6]] as const) {
    desk.time += 2_000;
    desk.turns.use(1, { processors: 1.5, memoryGiB, processorSeconds });
  }
  expect(desk.row("a")).toMatchObject({ peakMemoryGiB: 5, processorSeconds: 6 });
  expect(desk.turns.view().running[0]).toMatchObject({ processors: 1.5, memoryGiB: 1 });
});

test("a peak between two reports is kept too", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const runner = makeRunner(desk, "run", 1);
  runner.connect();
  desk.turns.use(runner.id, { processors: 1, memoryGiB: 1, peakMemoryGiB: 5, processorSeconds: 2 });
  desk.turns.use(runner.id, { processors: 1, memoryGiB: 0, peakMemoryGiB: 4, processorSeconds: 3 });
  runner.end();
  expect(desk.row("run")).toMatchObject({ peakMemoryGiB: 5, processorSeconds: 3, state: "passed" });
});

/** A long one that is expected to use 4 of the 8 processors, and what it then reports, every 2 s for as long as it is told. */
function makeGreedy() {
  const desk = makeDesk();
  desk.turns.begin();
  const greedy = makeRunner(desk, "greedy", 1);
  greedy.connect();
  const uses = (processors: number, seconds: number) => {
    for (let second = 0; second < seconds; second += 2) {
      desk.time += 2_000;
      desk.turns.use(greedy.id, { processors, memoryGiB: 1, processorSeconds: 1 });
      desk.turns.schedule();
    }
  };
  let pid = 1;
  /** Another one that is expected to use 4 comes, and gives up at once if it has to wait. */
  const another = () => {
    const runner = makeRunner(desk, `another ${++pid}`, pid);
    runner.connect();
    const heard = runner.last();
    runner.end("stopped", null);
    return heard;
  };
  const noRoom = { type: "waiting", reasons: [{ type: "processors", needs: 4 }] };
  return { desk, greedy, uses, another, noRoom };
}

test("a run that uses far more than expected for a minute keeps others from starting, until it uses less again", () => {
  const { uses, another, noRoom, desk } = makeGreedy();
  uses(8, 60);
  expect(another()).toMatchObject(noRoom);
  // What the scheduler counts isn't what is learned or shown as expected.
  const shown = () => desk.turns.view().running[0]!;
  expect(shown().expected.processors).toBe(4);
  expect(shown().countsFor).toBeCloseTo(8, 0);
  uses(4, 10);
  expect(another()).toMatchObject(noRoom);
  uses(4, 60);
  expect(shown().countsFor).toBeNull();
  expect(another().type).toBe("granted");
});

test("a short peak holds nobody up, and a quiet minute lets nobody else in", () => {
  const { uses, another, noRoom } = makeGreedy();
  uses(3, 60);
  for (let i = 0; i < 5; i++) {
    uses(8, 8);
    expect(another().type).toBe("granted");
    uses(3, 60);
  }
  const quiet = makeGreedy();
  const beside = makeRunner(quiet.desk, "beside", 99);
  beside.connect();
  quiet.uses(0, 60);
  expect(another().type).toBe("granted");
  expect(quiet.another()).toMatchObject(noRoom);
});

test("a run whose use isn't known counts as expected: after its runner was away, and after a restart of the service", () => {
  const { desk, greedy, uses, another, noRoom } = makeGreedy();
  uses(8, 60);
  greedy.disconnect();
  expect(another().type).toBe("granted");
  greedy.connect();
  expect(another().type).toBe("granted");
  // The time that it was away isn't taken for one in which it used as much as at the first report.
  desk.time += 300_000;
  uses(8, 2);
  expect(another().type).toBe("granted");
  uses(8, 60);
  expect(another()).toMatchObject(noRoom);
  desk.restart();
  greedy.connect();
  desk.turns.begin();
  expect(another().type).toBe("granted");
});

test("with nothing else running, a run that is expected to need everything starts once the greedy one has ended", () => {
  const { desk, greedy, uses } = makeGreedy();
  uses(8, 60);
  desk.costs = () => ({ processors: 20, memoryGiB: 1, ms: 60_000 });
  const big = makeRunner(desk, "big", 50);
  big.connect();
  expect(big.last()).toMatchObject({ type: "waiting", reasons: [{ type: "processors", needs: 20 }] });
  greedy.end();
  expect(big.last().type).toBe("granted");
});

test("when a run ends, those of its sort that wait are expected anew, and no others", () => {
  const desk = makeDesk();
  desk.turns.begin();
  const runs = ["same", "same", "same", "same", "other"].map((name, i) => {
    const runner = makeRunner(desk, `run ${i}`, i + 1, { name });
    runner.connect();
    return runner;
  });
  expect(runs.map((runner) => runner.last().type)).toEqual(["granted", "granted", "waiting", "waiting", "waiting"]);
  desk.costs = () => ({ processors: 2, memoryGiB: 1, ms: 60_000 });
  runs[0]!.end();
  // The one that runs keeps its 4 processors, and beside it two of 2 fit now.
  expect(runs.slice(1).map((runner) => runner.last().type)).toEqual(["granted", "granted", "granted", "waiting"]);
  expect([1, 2, 3, 4].map((i) => desk.row(`run ${i}`).expectedProcessors)).toEqual([4, 2, 2, 4]);
});

test("a runner hears only what is new", () => {
  const desk = makeDesk();
  const a = makeRunner(desk, "a", 1);
  a.connect();
  for (let i = 0; i < 5; i++) desk.turns.schedule();
  expect(a.heard).toHaveLength(1);
});

test("after several holds that let go at once, two heavy runs of their sort still don't go together", () => {
  for (const hold of [false, true]) {
    const desk = makeDesk();
    desk.costs = learnedCosts(desk.config, desk.store);
    desk.turns.begin();
    for (let i = 0; i < 3; i++) addPast(desk.store, { hold, processors: 7, memoryGiB: 20 });
    for (let i = 0; i < 10; i++) {
      const light = makeRunner(desk, `light ${i}`, 10 + i, { name: "test", hold: true });
      light.connect();
      desk.turns.use(light.id, { processors: 0.1, memoryGiB: 0.1, processorSeconds: 0.1 });
      desk.time += 300;
      light.end("passed", null);
    }
    const heavy = [1, 2, 3].map((pid) => makeRunner(desk, `heavy ${pid}`, pid, { name: "test", hold }));
    for (const runner of heavy) runner.connect();
    expect(heavy.map((runner) => runner.last().type)).toEqual(["granted", "waiting", "waiting"]);
  }
});

/** 3 runs of 10 minutes that passed, and then one more that takes this long by the clock. What is expected then. */
function afterRun(sleepsFor: number, then: "wakes first" | "ends first") {
  const desk = makeDesk();
  for (let i = 0; i < 3; i++) addPast(desk.store, { project: "a game", name: "x", minutes: 10, processors: 2 });
  desk.costs = learnedCosts(defaultConfig, desk.store);
  desk.restart();
  desk.turns.begin();
  const run = makeRunner(desk, "x", 1, { project: "a game" });
  run.connect();
  const work = (minutes: number) => {
    for (let i = 0; i < minutes * 30; i++) {
      desk.time += 2_000;
      desk.turns.schedule();
    }
  };
  work(5);
  desk.time += sleepsFor;
  if (then === "wakes first") work(5);
  desk.turns.use(run.id, { processors: 2, processorSeconds: 1200, memoryGiB: 1 });
  run.end();
  return desk.row("x");
}

test("a run during which the computer slept is marked, also if it ends before the service looks again", () => {
  const hour = 3_600_000;
  expect(afterRun(8 * hour, "wakes first")).toMatchObject({ state: "passed", slept: 1 });
  expect(afterRun(8 * hour, "ends first")).toMatchObject({ state: "passed", slept: 1 });
  expect(afterRun(0, "wakes first")).toMatchObject({ state: "passed", slept: 0 });
  // The service was only busy.
  expect(afterRun(50_000, "wakes first")).toMatchObject({ state: "passed", slept: 0 });
});

test("a run that starts or waits after the computer slept isn't marked", () => {
  const desk = makeDesk();
  const [a, b] = [makeRunner(desk, "a", 1, { kind: "alone" }), makeRunner(desk, "b", 2)];
  a.connect();
  desk.turns.begin();
  b.connect();
  desk.time += 3_600_000;
  desk.turns.schedule();
  a.end();
  b.end();
  expect([desk.row("a").slept, desk.row("b").slept]).toEqual([1, 0]);
});

test("a run during which the computer slept teaches its memory, and neither time nor processors", () => {
  const { store } = makeDesk();
  const cost = () => learnedCosts(defaultConfig, store)({ project: "a game", name: "test", work: null });
  for (let i = 0; i < 3; i++) addPast(store, { minutes: 10, processors: 7 });
  for (let i = 0; i < 10; i++) store.update(addPast(store, { minutes: 500, processors: 0.1, memoryGiB: 10 }).id, { slept: 1 });
  const { processors, memoryGiB, ms } = cost();
  expect({ processors, memoryGiB: Math.round(memoryGiB), ms }).toEqual({ processors: 7, memoryGiB: 11, ms: 600_000 });
});
