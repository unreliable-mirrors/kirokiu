// What `kirokiu stats` tells: what each sort of run cost lately, and how good the expectations were. It reads the
// database itself, so it works without a service, and beside one without disturbing it.

import { existsSync } from "node:fs";
import { lastRuns, median, msOf, processorsOf } from "./costs.ts";
import { Store, type EndedRun, type Sort } from "./database.ts";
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

export interface SortStatistics extends Sort {
  /** All that started and ended. */
  runs: number;
  failed: number;
  /** When the last one ended. */
  lastAt: number;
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
    return store.sorts(name ?? null).map((sort) => statisticsOf(store, sort));
  } finally {
    store.close();
  }
}

function statisticsOf(store: Store, sort: ReturnType<Store["sorts"]>[number]): SortStatistics {
  const last = (which: Parameters<Store["lastOf"]>[1]) => store.lastOf(sort, which, lastRuns);
  const ofWork = last("timeOfWork");
  const passed = [...last("time"), ...ofWork].sort((a, b) => b.id - a.id).slice(0, lastRuns);
  const [busy, sized] = [last("processors"), last("memory")];
  // One that was stopped needed less than it would have, so it says nothing about the expectation.
  const whole = sized.filter(({ state }) => state === "passed" || state === "failed");
  return {
    ...sort,
    ms: { usual: middle(passed, msOf), off: middle(passed, (run) => offBy(run.expectedMs, msOf(run))) },
    msOfWork: middle(ofWork, (run) => msOf(run) / run.work!),
    processors: { usual: middle(busy, processorsOf), off: middle(busy, (run) => offBy(run.expectedProcessors, processorsOf(run))) },
    memoryGiB: {
      usual: sized.length === 0 ? null : { value: Math.max(...sized.map((run) => run.peakMemoryGiB!)), runs: sized.length },
      off: middle(whole, (run) => offBy(run.expectedMemoryGiB, run.peakMemoryGiB!)),
    },
    waitedMs: middle(last("waiting"), (run) => Math.max(0, run.startedAt - run.askedAt)),
  };
}

const offBy = (expected: number, real: number) => Math.abs(expected - real) / Math.max(real, 1e-3);

function middle(runs: readonly EndedRun[], valueOf: (run: EndedRun) => number): Known | null {
  const value = median(runs.map(valueOf));
  return value === null ? null : { value, runs: runs.length };
}
