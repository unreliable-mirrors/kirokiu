// What a run is expected to cost, from the last ones of its sort. The rules are in the architecture, "What a run costs".

import type { Config } from "../config.ts";
import type { Cost } from "../scheduler/types.ts";
import type { EndedRun, RunRow, Store } from "./database.ts";

/** Asked when a run joins the queue, and again while it waits whenever one of its sort has ended. */
export type Costs = (run: Pick<RunRow, "project" | "name" | "work">) => Cost;

/** How many of the last runs count. */
export const lastRuns = 10;
/** With fewer that passed it counts as an ordinary place at least. */
const enoughRuns = 3;
/** On top of the highest peak. */
const memoryMargin = 1.1;
const unknownMs = 10 * 60 * 1000;

/** Nothing is known, so each counts as an ordinary place for 10 minutes. */
export const ordinaryCosts =
  ({ ordinaryPlace }: Config): Costs =>
  () => ({ ...ordinaryPlace, ms: unknownMs });

export const learnedCosts =
  ({ ordinaryPlace }: Config, store: Pick<Store, "lastOf">): Costs =>
  (run) => {
    // One that failed shows at least what it needed: it may raise what is expected, and never lower it. Otherwise a few
    // that fail at once, as the code doesn't compile, would make a heavy sort look small. The same goes for a `hold`, as
    // one whose caller was killed looks like one that did its work.
    const passed = store.lastOf(run, "allOfPassed", lastRuns);
    const peaks = [...passed, ...store.lastOf(run, "memory", lastRuns)].map(({ peakMemoryGiB }) => peakMemoryGiB!);
    const inUse = [passed, store.lastOf(run, "processors", lastRuns)].map((runs) => quantile(runs.map(processorsOf), 0.75) ?? 0);
    const memoryGiB = Math.max(0, ...peaks) * memoryMargin;
    const processors = Math.max(...inUse);
    // How long a `hold` took says nothing about an amount of work.
    const ofHolds = run.work ? [] : store.lastOf(run, "timeOfHold", lastRuns).map(msOf);
    const ms = Math.max(expectedMs(run, store) ?? unknownMs, quantile(ofHolds, 0.75) ?? 0);
    if (passed.length >= enoughRuns) return { processors, memoryGiB, ms };
    return {
      processors: Math.max(ordinaryPlace.processors, processors),
      memoryGiB: Math.max(ordinaryPlace.memoryGiB, memoryGiB),
      ms,
    };
  };

/** Like is compared with like: a run with `--work` with others that had it. If there are none, with the others as they are. */
function expectedMs(run: Parameters<Costs>[0], store: Pick<Store, "lastOf">): number | null {
  const withWork = () => store.lastOf(run, "timeOfWork", lastRuns);
  const without = () => store.lastOf(run, "time", lastRuns).map(msOf);
  const { work } = run;
  if (!work) return median(without()) ?? median(withWork().map(msOf));
  const msOfOne = median(withWork().map((each) => msOf(each) / each.work!));
  return msOfOne === null ? median(without()) : msOfOne * work;
}

export const msOf = ({ startedAt, endedAt }: Pick<EndedRun, "startedAt" | "endedAt">): number => Math.max(1, endedAt - startedAt);

/** Logical processors in use, on average. */
export const processorsOf = (run: Pick<EndedRun, "startedAt" | "endedAt" | "processorSeconds">): number => run.processorSeconds! / (msOf(run) / 1000);

export const median = (values: readonly number[]): number | null => quantile(values, 0.5);

/** The value that this share of them is under. Between two of them it is in between too. Null if there are none. */
export function quantile(values: readonly number[], share: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * share;
  const [low, high] = [sorted[Math.floor(at)]!, sorted[Math.ceil(at)]!];
  return low + (high - low) * (at - Math.floor(at));
}
