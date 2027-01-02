// Plays hours of queueing in milliseconds: runs that come at given times, a computer, and a rule that says who starts.

import type { Cost, Kind, RunId } from "../../src/scheduler/types.ts";

export const minutes = (count: number) => count * 60_000;

export interface Plan {
  id: RunId;
  /** When it comes. */
  at: number;
  kind: Kind;
  expected: Cost;
  /** What it really takes. The rule never sees it. */
  real: Cost;
  /** When a person moves it to the front. */
  moved?: number;
  /** The processors it uses go up and down around the real ones: times each of these in turn, for `everyMs` of its work. */
  swing?: { everyMs: number; factors: readonly number[] };
}

export interface Machine {
  processors: number;
  memoryGiB: number;
  /** Memory that other programs use, at each moment. */
  others?: (now: number) => number;
}

/** What a rule may look at. */
export interface Scene {
  now: number;
  processors: number;
  memoryGiB: number;
  freeMemoryGiB: number;
  running: { id: RunId; kind: Kind; expected: Cost; startedAt: number; memoryGiB: number; processors: number }[];
  waiting: { id: RunId; kind: Kind; expected: Cost; askedAt: number; movedToFrontAt: number | null }[];
}

/** Says who starts now. It may remember things from one call to the next. */
export type Rule = (scene: Scene) => RunId[];

export interface Outcome {
  runs: Ran[];
  /** Of all runs together. */
  waitedMs: number;
  /** Until the last one ended. */
  tookMs: number;
  /** Used processor time, as a share of all there was. */
  processorsUsed: number;
  memoryUsed: number;
  lowestFreeGiB: number;
  /** At any moment. Above what the computer has, all go slower. */
  mostProcessorsWanted: number;
}

export interface Ran extends Plan {
  startedAt: number;
  endedAt: number;
  waitedMs: number;
}

interface Active {
  plan: Plan;
  startedAt: number;
  /** Of its work, as if it had all the processors it wants. */
  doneMs: number;
  /** What it got of the processors since the last look. 0 before the first one. */
  processors: number;
}

/** A run gets to its peak of memory after this share of its time. */
const climb = 0.2;

/**
 * When more processors are wanted than there are, all go slower by the same share, whatever the rule is.
 * The rule is asked at each change, and every `tickMs` while somebody waits.
 */
export function simulate(machine: Machine, plans: readonly Plan[], rule: Rule, tickMs = 10_000): Outcome {
  const coming = [...plans].sort((a, b) => a.at - b.at || a.id - b.id);
  const moves = plans.flatMap(({ moved }) => (moved === undefined ? [] : [moved]));
  const patience = Math.max(0, ...plans.map(({ at }) => at)) + 20 * plans.reduce((sum, { real }) => sum + real.ms, minutes(60));
  const waiting: Plan[] = [];
  let active: Active[] = [];
  const ran: Ran[] = [];
  let now = coming[0]?.at ?? 0;
  const began = now;
  let processorMs = 0;
  let memoryMs = 0;
  let lowestFreeGiB = machine.memoryGiB;
  let mostProcessorsWanted = 0;

  const memoryOf = ({ plan, doneMs }: Active) => plan.real.memoryGiB * Math.min(1, doneMs / (plan.real.ms * climb));

  const wantedBy = ({ plan: { real, swing }, doneMs }: Active) =>
    swing ? real.processors * swing.factors[Math.floor(doneMs / swing.everyMs) % swing.factors.length]! : real.processors;
  const untilSwing = ({ plan: { swing }, doneMs }: Active) => (swing ? swing.everyMs - (doneMs % swing.everyMs) : Infinity);

  while (coming.length + waiting.length + active.length > 0) {
    while (coming[0] && coming[0].at <= now) waiting.push(coming.shift()!);

    const used = active.reduce((sum, each) => sum + memoryOf(each), machine.others?.(now) ?? 0);
    const freeMemoryGiB = Math.max(0, machine.memoryGiB - used);
    lowestFreeGiB = Math.min(lowestFreeGiB, freeMemoryGiB);
    if (waiting.length > 0) {
      const started = rule({
        now,
        processors: machine.processors,
        memoryGiB: machine.memoryGiB,
        freeMemoryGiB,
        running: active.map((each) => ({
          id: each.plan.id,
          kind: each.plan.kind,
          expected: each.plan.expected,
          startedAt: each.startedAt,
          memoryGiB: memoryOf(each),
          processors: each.processors,
        })),
        waiting: waiting.map(({ id, kind, expected, at, moved }) => ({
          id,
          kind,
          expected,
          askedAt: at,
          movedToFrontAt: moved !== undefined && moved <= now ? moved : null,
        })),
      });
      for (const id of started) {
        const at = waiting.findIndex((plan) => plan.id === id);
        if (at < 0) throw new Error(`Run ${id} was started, but doesn't wait`);
        active.push({ plan: waiting.splice(at, 1)[0]!, startedAt: now, doneMs: 0, processors: 0 });
      }
    }
    if (now > patience) throw new Error(`It stands still: ${waiting.map(({ id }) => id).join(", ")} never start`);

    const wanted = active.reduce((sum, each) => sum + wantedBy(each), 0);
    mostProcessorsWanted = Math.max(mostProcessorsWanted, wanted);
    const speed = Math.min(1, machine.processors / wanted);
    const next = Math.min(
      coming[0]?.at ?? Infinity,
      waiting.length > 0 ? now + tickMs : Infinity,
      ...moves.filter((moment) => moment > now),
      ...active.map((each) => {
        const ms = Math.min(each.plan.real.ms - each.doneMs, untilSwing(each));
        return now + Math.max(1, Math.ceil(ms / speed));
      }),
    );
    if (next === Infinity) break;
    const passed = next - now;
    processorMs += Math.min(wanted, machine.processors) * passed;
    memoryMs += active.reduce((sum, each) => sum + memoryOf(each), 0) * passed;
    now = next;
    for (const each of active) {
      each.processors = wantedBy(each) * speed;
      each.doneMs += passed * speed;
    }
    active = active.filter(({ plan, startedAt, doneMs }) => {
      if (doneMs < plan.real.ms - 1e-3) return true;
      ran.push({ ...plan, startedAt, endedAt: now, waitedMs: startedAt - plan.at });
      return false;
    });
  }

  const tookMs = now - began;
  return {
    runs: ran.sort((a, b) => a.id - b.id),
    waitedMs: ran.reduce((sum, { waitedMs }) => sum + waitedMs, 0),
    tookMs,
    processorsUsed: processorMs / (machine.processors * tookMs),
    memoryUsed: memoryMs / (machine.memoryGiB * tookMs),
    lowestFreeGiB,
    mostProcessorsWanted,
  };
}
