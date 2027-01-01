// What each sort of run cost lately, and how good the expectations were: for `kirokiu stats`, and for the history on the
// dashboard. The command reads the database itself, so it works without a service, and beside one without disturbing it.

import { existsSync } from "node:fs";
import { lastRuns, median, msOf, processorsOf } from "./costs.ts";
import { Store, type EndedRun, type EndedSort, type Telling } from "./database.ts";
import { databaseFile } from "./files.ts";

/** A number, and how many runs it rests on. */
export interface Known {
  value: number;
  runs: number;
}

/** How far off the expectation was from what came, as a share of what came. 0.5: half of it too much or too little. */
export interface Measured {
  usual: Known | null;
  off: Known | null;
}

export interface SortStatistics extends EndedSort {
  ms: Measured;
  /** For each unit of `--work`. */
  msOfWork: Known | null;
  processors: Measured;
  /** `usual` is the highest peak. */
  memoryGiB: Measured;
  waitedMs: Known | null;
}

/** The sort that ran last is the first. With a name only those that are called so, in any project. */
export function readStatistics(home: string, name?: string): SortStatistics[] {
  const path = databaseFile(home);
  if (!existsSync(path)) return [];
  const store = new Store(path, 0, "read");
  try {
    return statisticsIn(store, name);
  } finally {
    store.close();
  }
}

export const statisticsIn = (store: Pick<Store, "sorts" | "lastOf">, name?: string): SortStatistics[] =>
  store.sorts(name ?? null).map((sort) => statisticsOf(sort, (which) => store.lastOf(sort, which, lastRuns)));

/** Of a run, what its costs are told from. */
export type Told = Pick<
  EndedRun,
  | "id" | "state" | "work" | "askedAt" | "startedAt" | "endedAt"
  | "processorSeconds" | "peakMemoryGiB" | "expectedProcessors" | "expectedMemoryGiB" | "expectedMs"
>;

interface Measure {
  /** The runs that tell something about it. */
  which: readonly Telling[];
  expected(run: Told): number;
  real(run: Told): number;
}

export const measures = {
  ms: { which: ["time", "timeOfHold", "timeOfWork"], expected: (run) => run.expectedMs, real: msOf },
  processors: { which: ["processors"], expected: (run) => run.expectedProcessors, real: processorsOf },
  memoryGiB: { which: ["memory"], expected: (run) => run.expectedMemoryGiB, real: (run) => run.peakMemoryGiB! },
} satisfies Record<string, Measure>;

/** One that was stopped needed less than it would have, so it says nothing about the expectation. */
export const isWhole = ({ state }: Pick<Told, "state">): boolean => state === "passed" || state === "failed";

export const waitedOf = ({ askedAt, startedAt }: Pick<Told, "askedAt" | "startedAt">): number => Math.max(0, startedAt - askedAt);

/** `last` gives the last runs of this sort that tell something: `lastRuns` at most, the last one first. */
export function statisticsOf(sort: EndedSort, last: (which: Telling) => readonly Told[]): SortStatistics {
  const measured = ({ which, expected, real }: Measure, usual?: typeof median): Measured => {
    const runs = which.flatMap((each) => last(each)).sort((a, b) => b.id - a.id).slice(0, lastRuns);
    return { usual: known(runs, real, usual), off: known(runs.filter(isWhole), (run) => offBy(expected(run), real(run))) };
  };
  return {
    ...sort,
    ms: measured(measures.ms),
    msOfWork: known(last("timeOfWork"), (run) => msOf(run) / run.work!),
    processors: measured(measures.processors),
    memoryGiB: measured(measures.memoryGiB, (peaks) => (peaks.length === 0 ? null : Math.max(...peaks))),
    waitedMs: known(last("waiting"), waitedOf),
  };
}

const offBy = (expected: number, real: number) => Math.abs(expected - real) / Math.max(real, 1e-3);

function known(runs: readonly Told[], valueOf: (run: Told) => number, usual = median): Known | null {
  const value = usual(runs.map(valueOf));
  return value === null ? null : { value, runs: runs.length };
}
