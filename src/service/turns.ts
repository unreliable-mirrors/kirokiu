// Who has a turn and who waits. This is the service without its network: it is told what happens, asks the scheduler,
// writes down what was decided, and only then tells the runners.
//
// No run may be lost or started twice, even if the service or a connection ends between any two lines. So:
// - A turn is in the database before its runner hears of it. A runner that missed the message asks again with the same
//   key, and gets the same turn.
// - A turn ends when its runner says so, or when the runner's process is gone. A closed connection alone ends nothing.

import type { Config } from "../config.ts";
import type { ProcessId } from "../platform/process.ts";
import { expectedEnd, overuse, schedule } from "../scheduler/schedule.ts";
import type { Computer, Decision, Reservation, RunId, Start } from "../scheduler/types.ts";
import type { Bridge, Owner } from "./bridge.ts";
import type { Costs } from "./costs.ts";
import type { RunRow, Store } from "./database.ts";
import type { Ending, EndState, OneRun, QueueView, RunnerMessage, ServiceMessage, Use } from "./protocol.ts";

/** The connection of a runner. */
export interface Runner {
  send(message: ServiceMessage): void;
}

export interface World {
  store: Store;
  config: Config;
  costs: Costs;
  now(): number;
  computer(): Computer;
  lives(process: ProcessId): boolean;
  /** Ends what a run left behind when its runner was killed. False if some of it is still there. */
  endLeftovers(run: RunId): boolean;
  /** To the older queue's lock files. Missing while it is off. */
  bridge?: Bridge | null;
  /** Since when the queue is paused, kept for the next service. Without it a pause ends with this one. */
  pause?: { read(): number | null; write(since: number | null): void };
  log(message: string): void;
}

/** A run that waits or runs. */
interface Current {
  row: RunRow;
  runner: Runner | null;
  /** The last thing that was measured. */
  use: Use | null;
  measuredAt: number | null;
  /** When a person asked for its end. Only its runner can end it, and tells when it has. */
  stoppingSince: number | null;
  /** The processors it uses, without short peaks. */
  steady: number;
  /** When `steady` was last worked out. Null while its use isn't known. */
  steadyAt: number | null;
  /** What `overuse` said of it. */
  overuse: number;
  /** The last thing that its runner was told, so that it hears only what is new. */
  told: string;
}

type Ask = Extract<RunnerMessage, { type: "ask" }>;

/** It looks every 2 s. After a longer silence than this the computer slept, or was too busy to tell how long a run takes. */
const sleptMs = 60_000;

/**
 * Over about this time the processors of a run are averaged, the latest counting most. Six runs of a test suite were
 * measured, and used up to 4 times their average for a few seconds. Averaged like this, the highest was 1.3 times what
 * would be expected after them. With 10 s it was 1.47 times, nearly `overuse`. One that goes on with 3 times as much is
 * noticed after about 14 s, and one with twice as much after 28.
 */
const steadyMs = 20_000;

/** Each round has one place less to give, so this is never reached. But a service that hangs would stop everybody. */
const mostRounds = 1_000;

export class Turns {
  readonly #world: World;
  readonly #runs = new Map<RunId, Current>();
  #beginning = true;
  #stopped = false;
  #decision: Decision | null = null;
  #pausedSince: number | null;
  #lookedAt: number;

  /** Goes on with what the database knows. Nothing is granted until `begin`, so that runners can come back first. */
  constructor(world: World) {
    this.#world = world;
    this.#pausedSince = world.pause?.read() ?? null;
    this.#lookedAt = world.now();
    for (const row of world.store.current()) this.#keep(row);
    this.check();
  }

  get beginning(): boolean {
    return this.#beginning;
  }

  get ids(): ReadonlySet<RunId> {
    return new Set(this.#runs.keys());
  }

  /** Whether it waits or runs. */
  has(id: RunId): boolean {
    return this.#runs.has(id);
  }

  count(state: "running" | "waiting"): number {
    return this.#in(state).length;
  }

  begin(): void {
    this.#beginning = false;
    this.schedule();
  }

  /** The service ends: nobody is granted anything, and what the closing connections mean is for the next one to say. */
  stop(): void {
    this.#stopped = true;
  }

  /** Returns the number of the run, for what its runner says next. */
  ask(runner: Runner, ask: Ask): RunId {
    const row = this.#rowFor(ask);
    if (row.state !== "waiting" && row.state !== "running") {
      // Its end was written down, but the runner didn't hear it.
      runner.send({ type: "ended", id: row.id });
      return row.id;
    }
    const run = this.#runs.get(row.id) ?? this.#keep(row);
    // If it had another connection, that one is dead, and its end will mean nothing any more.
    run.runner = runner;
    forgetSteady(run);
    run.told = "";
    if (run.row.state === "running") this.#tell(run, { type: "granted", id: row.id, grantedAt: run.row.startedAt! });
    // It may not have heard it before its last connection broke.
    if (run.stoppingSince !== null) runner.send({ type: "stop", id: row.id });
    this.schedule();
    return row.id;
  }

  #rowFor(ask: Ask): RunRow {
    const { store, costs, now } = this.#world;
    const known = store.find(ask.key);
    if (!known) {
      return store.add({
        id: ask.id,
        key: ask.key,
        request: ask.request,
        process: ask.process,
        askedAt: Math.min(ask.askedAt, now()),
        startedAt: ask.grantedAt,
        expected: costs(ask.request),
      });
    }
    // The runner is right: it may be running its command. This can't happen unless a process was wrongly taken for
    // gone, or the computer lost what was written last.
    const isBack = known.state === "lost" || (known.state === "waiting" && ask.grantedAt !== null);
    if (!isBack) return known;
    const startedAt = ask.grantedAt ?? null;
    this.#change(known, { state: startedAt === null ? "waiting" : "running", startedAt, endedAt: null });
    const current = this.#runs.get(known.id);
    if (current) current.row = known;
    return known;
  }

  use(id: RunId, use: Use): void {
    const run = this.#runs.get(id);
    if (run?.row.state !== "running") return;
    this.#world.store.together(() => {
      this.#change(run.row, {
        processorSeconds: use.processorSeconds,
        peakMemoryGiB: Math.max(use.memoryGiB, use.peakMemoryGiB ?? 0, run.row.peakMemoryGiB ?? 0),
      });
      this.#world.store.addSample(id, this.#world.now(), use);
    });
    run.use = use;
    run.measuredAt = this.#world.now();
    this.#steady(run, use.processors);
  }

  /** The first report after a start or a break only sets the clock, as nobody knows how long it stands for. */
  #steady(run: Current, processors: number): void {
    const now = this.#world.now();
    const ms = Math.max(0, now - (run.steadyAt ?? now));
    run.steady += (processors - run.steady) * (1 - Math.exp(-ms / steadyMs));
    run.steadyAt = now;
    run.overuse = overuse(run.row.expectedProcessors, run.steady, run.overuse);
  }

  /** Nothing new starts until a person lets it go on. What runs isn't touched. */
  pause(isPaused: boolean): void {
    if (isPaused === (this.#pausedSince !== null)) return;
    const since = isPaused ? this.#world.now() : null;
    // First for the next service: if that fails, nothing has changed.
    this.#world.pause?.write(since);
    this.#pausedSince = since;
    this.schedule();
  }

  /** False if it doesn't wait any more. */
  moveToFront(id: RunId): boolean {
    const row = this.#runs.get(id)?.row;
    if (row?.state !== "waiting") return false;
    const before = this.#in("waiting").map((run) => run.row.movedToFrontAt ?? 0);
    // The last one moved is the first, also if two are moved in the same millisecond.
    this.#change(row, { movedToFrontAt: Math.max(this.#world.now(), ...before.map((at) => at + 1)) });
    this.schedule();
    return true;
  }

  /**
   * Asks its runner to end it. The turn is free once that has done so, as only then its memory is. A `hold` gives its
   * turn back, and can't end the work. False if it is over already.
   */
  askToStop(id: RunId): boolean {
    const run = this.#runs.get(id);
    if (!run) return false;
    run.stoppingSince ??= this.#world.now();
    run.runner?.send({ type: "stop", id });
    return true;
  }

  /** Saying it twice changes nothing. */
  end(runner: Runner, id: RunId, { result, exitCode }: Ending): void {
    // Right after waking this may come before the next look.
    this.#noticeSleep();
    const run = this.#runs.get(id);
    if (run) {
      const state = run.row.state === "waiting" ? "stopped" : result;
      this.#change(run.row, { state, exitCode, endedAt: this.#world.now() });
      this.#runs.delete(id);
      // Now, while its runner is still there: until then nobody takes its file for a dead one's.
      this.#world.bridge?.release(processOf(run.row));
    }
    runner.send({ type: "ended", id });
    if (!run) return;
    this.#expectAnew(run.row);
    this.schedule();
  }

  /** Those of the same sort that still wait count as what is known by now. One that runs keeps what it was granted. */
  #expectAnew({ project, name }: RunRow): void {
    for (const { row } of this.#in("waiting")) {
      if (row.project !== project || row.name !== name) continue;
      const { processors, memoryGiB, ms } = this.#world.costs(row);
      this.#change(row, { expectedProcessors: processors, expectedMemoryGiB: memoryGiB, expectedMs: ms });
    }
  }

  /** The connection closed. The run keeps its turn or its place for as long as its runner lives. */
  disconnected(runner: Runner, id: RunId): void {
    const run = this.#runs.get(id);
    if (run?.runner !== runner) return;
    run.runner = null;
    forgetSteady(run);
    this.check();
    this.schedule();
  }

  /** Frees what belongs to runners that ended without a word. */
  check(): void {
    if (this.#stopped) return;
    let freed = false;
    for (const { row, runner } of [...this.#runs.values()]) {
      if (runner || this.#world.lives(processOf(row))) continue;
      // First the memory has to be free, and only then the turn. What a `hold` stands for isn't ours to end.
      if (row.state === "running" && !row.hold && !this.#world.endLeftovers(row.id)) continue;
      this.#world.log(`Run ${row.id} was ${row.state}, and its runner is gone`);
      this.#change(row, { state: "lost", endedAt: this.#world.now() });
      this.#runs.delete(row.id);
      freed = true;
    }
    if (freed) this.schedule();
  }

  /** Asks the scheduler and does what it says. */
  schedule(): void {
    if (this.#stopped) return;
    this.#noticeSleep();
    const { bridge, log } = this.#world;
    const now = this.#world.now();
    bridge?.look([...this.#runs.values()].map(({ row }) => ownerOf(row)));
    // After the memory of the runs, which was measured before.
    const computer = this.#world.computer();
    for (let round = 1; ; round++) {
      const decision = this.#decide(now, computer);
      // At the beginning no file is given back either, as its runner may be about to return.
      const start = bridge && !this.#beginning ? bridge.take(decision) : decision.start;
      const isDone = start.length === decision.start.length;
      this.#carryOut(start, isDone ? decision.reservation : null, now);
      if (!isDone && round < mostRounds) continue;
      if (!isDone) log("The older queue's places can't be made out. The next look tries again");

      this.#decision = decision;
      for (const { run, place, reasons, expectedStart } of decision.waiting) {
        this.#tell(this.#runs.get(run)!, { type: "waiting", id: run, place, reasons, expectedStart });
      }
      return;
    }
  }

  /** Nothing runs while the computer sleeps, nor does this. What ran meanwhile took less time than the clock says. */
  #noticeSleep(): void {
    const now = this.#world.now();
    const isLong = now - this.#lookedAt > sleptMs;
    this.#lookedAt = now;
    if (isLong) for (const { row } of this.#in("running")) this.#change(row, { slept: 1 });
  }

  #decide(now: number, computer: Computer): Decision {
    const picture = this.#world.bridge?.picture();
    const running = this.#in("running").map(({ row, use, overuse }) => ({
      id: row.id,
      kind: row.kind,
      expected: expected(row),
      startedAt: row.startedAt!,
      memoryGiB: use?.memoryGiB ?? 0,
      processors: overuse,
      passed: row.passed === 1,
      place: picture?.placeOf.get(row.id) ?? null,
    }));
    return schedule(
      {
        now,
        running: picture ? [...running, ...picture.others] : running,
        // One whose runner isn't there couldn't use its turn, and would keep the place empty.
        waiting: this.#in("waiting")
          .filter(({ runner }) => runner)
          .map(({ row }) => ({
            id: row.id,
            kind: row.kind,
            expected: expected(row),
            askedAt: row.askedAt,
            movedToFrontAt: row.movedToFrontAt,
            reservedAt: row.reservedAt,
          })),
        computer,
        hold: this.#beginning ? "beginning" : this.#pausedSince !== null ? "paused" : null,
        places: picture?.places ?? null,
      },
      this.#world.config,
    );
  }

  /** First all of it in the database, and then the runners hear of it. */
  #carryOut(start: readonly Start[], reservation: Reservation | null, now: number): void {
    const { store } = this.#world;
    const changes = new Map<Current, Partial<RunRow>>();
    for (const { run, passed } of start) {
      changes.set(this.#runs.get(run)!, { state: "running", startedAt: now, passed: passed ? 1 : 0 });
    }
    const reserved = reservation && this.#runs.get(reservation.run)!;
    if (reserved && reserved.row.reservedAt === null) changes.set(reserved, { reservedAt: reservation.since });
    if (changes.size > 0) {
      store.together(() => {
        for (const [{ row }, change] of changes) store.update(row.id, change);
      });
      for (const [{ row }, change] of changes) Object.assign(row, change);
    }
    for (const { run } of start) this.#tell(this.#runs.get(run)!, { type: "granted", id: run, grantedAt: now });
  }

  view(): QueueView {
    const places = new Map(this.#decision?.waiting.map((waiting) => [waiting.run, waiting]));
    const waiting = this.#in("waiting").map(({ row, runner, stoppingSince }) => {
      const { place, reasons, expectedStart } = (runner && places.get(row.id)) || { place: null, reasons: [], expectedStart: null };
      return { ...viewOf(row), stoppingSince, place, reasons, expectedStart };
    });
    return {
      now: this.#world.now(),
      beginning: this.#beginning,
      pausedSince: this.#pausedSince,
      running: this.#in("running")
        .map(({ row, use, measuredAt, stoppingSince, overuse }) => ({
          ...viewOf(row),
          stoppingSince,
          startedAt: row.startedAt!,
          expectedEnd: expectedEnd({ startedAt: row.startedAt!, expected: expected(row) }, this.#world.now()),
          processors: use?.processors ?? null,
          memoryGiB: use?.memoryGiB ?? null,
          measuredAt,
          countsFor: overuse > 0 ? overuse : null,
          peakMemoryGiB: row.peakMemoryGiB,
        }))
        .sort((a, b) => a.startedAt - b.startedAt || a.id - b.id),
      waiting: waiting.sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity) || a.id - b.id),
      ...(this.#world.bridge && { older: this.#world.bridge.view() }),
    };
  }

  /** Any run that there ever was, or null. */
  one(id: RunId): OneRun | null {
    const row = this.#runs.get(id)?.row ?? this.#world.store.get(id);
    if (!row) return null;
    const runner = { pid: row.pid, started: row.processStarted };
    const { waiting, running } = this.view();
    const waits = waiting.find((run) => run.id === id);
    if (waits) return { state: "waiting", ...waits, runner };
    const runs = running.find((run) => run.id === id);
    if (runs) return { state: "running", ...runs, runner };
    const { startedAt, endedAt, exitCode } = row;
    return { state: row.state as EndState, ...viewOf(row), startedAt, endedAt: endedAt!, exitCode, runner };
  }

  #keep(row: RunRow): Current {
    const run: Current = {
      row,
      runner: null,
      use: null,
      measuredAt: null,
      stoppingSince: null,
      steady: 0,
      steadyAt: null,
      overuse: 0,
      told: "",
    };
    this.#runs.set(row.id, run);
    return run;
  }

  #in(state: "running" | "waiting"): Current[] {
    return [...this.#runs.values()].filter(({ row }) => row.state === state);
  }

  /** First in the database: if that fails, nothing has changed. */
  #change(row: RunRow, changes: Partial<RunRow>): void {
    this.#world.store.update(row.id, changes);
    Object.assign(row, changes);
  }

  #tell(run: Current, message: ServiceMessage): void {
    const text = JSON.stringify(message);
    if (run.told === text) return;
    run.told = text;
    run.runner?.send(message);
  }
}

/** What it used before says nothing once its runner was away. Until it is known again, the run counts as expected. */
function forgetSteady(run: Current): void {
  [run.steady, run.steadyAt, run.overuse] = [0, null, 0];
}

const expected = (row: RunRow) => ({
  processors: row.expectedProcessors,
  memoryGiB: row.expectedMemoryGiB,
  ms: row.expectedMs,
});

const processOf = (row: RunRow): ProcessId => ({ pid: row.pid, started: row.processStarted });

const ownerOf = (row: RunRow): Owner => ({
  run: row.id,
  kind: row.kind,
  process: processOf(row),
  isRunning: row.state === "running",
  label: `kirokiu run ${row.id}: ${row.name}, ${row.project}`,
});

const viewOf = (row: RunRow) => ({
  id: row.id,
  project: row.project,
  name: row.name,
  command: JSON.parse(row.command) as string[],
  folder: row.folder,
  branch: row.branch,
  requester: row.requester,
  kind: row.kind,
  askedAt: row.askedAt,
  expected: expected(row),
  hold: row.hold === 1,
});
