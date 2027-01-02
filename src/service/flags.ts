// What looks wrong with a run. It is only shown: kirokiu stops nothing for it.

import { statSync } from "node:fs";
import type { RunId } from "../scheduler/types.ts";
import type { Flag } from "./page-protocol.ts";
import type { RunningView } from "./protocol.ts";
import { amount } from "../words.ts";

const silentMs = 10 * 60 * 1000;
/** Programs that only wait still wake up now and then. */
const idleProcessors = 0.05;
/** What was measured longer ago says nothing about now. On Linux a big run is looked at less often than others. */
const freshMs = 60_000;

/** What a run uses now, or null if nobody knows. */
export function useOf({ processors, memoryGiB, measuredAt }: RunningView, now: number) {
  if (processors === null || memoryGiB === null || measuredAt === null || now - measuredAt > freshMs) return null;
  return { processors, memoryGiB };
}

const sizeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

export class Flags {
  /** How long its log was, and since when it does nothing. */
  readonly #quiet = new Map<RunId, { size: number; since: number }>();

  constructor(private readonly logOf: (run: RunId) => string, private readonly size = sizeOf) {}

  /** Has to be called every few seconds, also if nobody looks. */
  look(running: readonly RunningView[], now: number): void {
    for (const id of this.#quiet.keys()) if (!running.some((run) => run.id === id)) this.#quiet.delete(id);
    for (const run of running) {
      const size = run.hold ? 0 : this.size(this.logOf(run.id));
      const last = this.#quiet.get(run.id);
      const use = useOf(run, now);
      const isQuiet = last?.size === size && use !== null && use.processors < idleProcessors;
      this.#quiet.set(run.id, { size, since: isQuiet ? last.since : now });
    }
  }

  of(run: RunningView, now: number): Flag[] {
    const flags: Flag[] = [];
    const since = this.#quiet.get(run.id)?.since ?? now;
    if (now - since >= silentMs) flags.push({ type: run.hold ? "idle" : "silent", since });
    if (now - run.startedAt > 2 * run.expected.ms) flags.push({ type: "late" });
    const { peakMemoryGiB: peakGiB, countsFor, expected } = run;
    if (countsFor !== null) flags.push({ type: "processors", countsFor, expected: expected.processors });
    // Only if the words show a difference: of a small run, 0.1 GiB instead of 0.1 is no news.
    if (peakGiB !== null && amount(peakGiB) !== amount(Math.min(peakGiB, expected.memoryGiB))) flags.push({ type: "memory", peakGiB, expectedGiB: expected.memoryGiB });
    return flags;
  }
}
