// What the dashboard and the service say to each other, over one WebSocket. Each message is one JSON text.

import type { RunId } from "../scheduler/types.ts";
import type { EndState, OlderQueue, OneRun, RunningView, WaitingView } from "./protocol.ts";
import type { SortStatistics } from "./statistics.ts";

/** What a person may want to look at. */
export type Flag =
  | { type: "silent"; since: number }
  /** A `hold`, whose output nobody here sees. */
  | { type: "idle"; since: number }
  | { type: "late" }
  /** So others wait for processors that were never expected to be taken. */
  | { type: "processors"; countsFor: number; expected: number }
  | { type: "memory"; peakGiB: number; expectedGiB: number };

/** The whole computer at one moment. */
export interface Moment {
  at: number;
  processors: number;
  memoryGiB: number;
  /** As the scheduler counts it. */
  freeMemoryGiB: number;
  /** What the running ones were granted and don't use. Null if nobody knows it any more: the service wasn't there. */
  kept: { processors: number; memoryGiB: number } | null;
}

export interface ThisComputer {
  processors: number;
  memoryGiB: number;
  /** Memory that no run is given. */
  spareGiB: number;
}

/** The command is a line to look at, and may be cut. */
export type PageRunning = Omit<RunningView, "command" | "branch"> & { command: string; flags: Flag[] };
export type PageWaiting = Omit<WaitingView, "command" | "branch"> & { command: string };

export interface PageQueue {
  beginning: boolean;
  pausedSince: number | null;
  running: PageRunning[];
  /** The next ones. */
  waiting: PageWaiting[];
  /** How many more wait. */
  more: number;
  older: OlderQueue | null;
}

/** What a person wants to see of the past. Null takes everything. */
export interface HistoryQuestion {
  /** Today is the first one. */
  days: number | null;
  project: string | null;
  requester: string | null;
  /** More about one sort. */
  sort: { project: string; name: string } | null;
}

/** Of the runs that started and ended, if nothing else is said. */
export interface Totals {
  runs: number;
  failed: number;
  /** Stopped, or ended by force. */
  cutShort: number;
  /** Without those during which the computer slept, as nobody knows how long they took. */
  ranMs: number;
  waitedMs: number;
  /** How many those are. */
  slept: number;
  /** Those that ended while they waited, and how long that was. They are in no other number. */
  gaveUp: number;
  gaveUpMs: number;
}

export type Step = "day" | "week" | "month";

/** The runs that ended in it. */
export interface Period {
  at: number;
  passed: number;
  failed: number;
  cutShort: number;
  ranMs: number;
  waitedMs: number;
}

/** How many runs needed less or more than was expected: under a half, under 0.8, up to 1.25, up to double, over that. */
export interface Expectation {
  farLess: number;
  less: number;
  right: number;
  more: number;
  farMore: number;
}

export interface SortRow extends SortStatistics {
  ranMs: number;
  waitedInAllMs: number;
}

interface Answer {
  /** When it was looked up. */
  now: number;
  since: number | null;
  /** All that there are, to choose from. */
  projects: string[];
  requesters: string[];
  totals: Totals;
  step: Step;
}

export interface AllHistory extends Answer {
  type: "all";
  periods: Period[];
  /** The one that ran longest in all is the first. */
  sorts: SortRow[];
  /** How many more there are. */
  moreSorts: number;
  expectations: Record<"ms" | "processors" | "memoryGiB", Expectation>;
}

/** Null where no run tells anything. */
export interface SortPeriod {
  at: number;
  runs: number;
  failed: number;
  /** Medians, and of the memory the highest peak. */
  ms: number | null;
  expectedMs: number | null;
  msOfWork: number | null;
  memoryGiB: number | null;
  expectedMemoryGiB: number | null;
}

/** One run that is over. */
export interface PastOne {
  id: RunId;
  state: EndState;
  name: string;
  hold: boolean;
  work: number | null;
  requester: string | null;
  branch: string | null;
  commit: string | null;
  endedAt: number;
  waitedMs: number;
  /** Null if it never started. */
  ms: number | null;
  exitCode: number | null;
  processors: number | null;
  memoryGiB: number | null;
  /** The computer slept meanwhile, so it took less than `ms`. */
  slept: boolean;
  hasLog: boolean;
}

export interface SortHistory extends Answer {
  type: "sort";
  project: string;
  name: string;
  /** Null if none of it started and ended in this time. */
  statistics: SortStatistics | null;
  periods: SortPeriod[];
  /** The last one first. */
  runs: PastOne[];
  moreRuns: number;
}

export type HistoryAnswer = AllHistory | SortHistory;

/** From the service. */
export type ToPage =
  /** The first one, once the page has shown its key. */
  | { type: "welcome"; computer: ThisComputer; past: Moment[]; version: string }
  /** Every second. Without it the page takes the connection for lost. */
  | { type: "now"; now: number; moment: Moment | null }
  /** Whenever something in it changes. */
  | { type: "queue"; now: number; queue: PageQueue }
  /** One more for the charts. */
  | { type: "past"; moment: Moment }
  /** The run that the page watches. */
  | { type: "run"; run: OneRun | null; hasOutput: boolean }
  /** `isCut`: something before it was left out. It may hold anything. */
  | { type: "output"; run: RunId; text: string; isCut: boolean }
  /** Nothing comes any more. */
  | { type: "over"; run: OneRun; hasOutput: boolean }
  /** The answer to an order. `trouble` is for the person who gave it. */
  | { type: "done"; order: number; trouble: string | null }
  /** The answer to the last question about the past. Null if that failed. */
  | { type: "history"; question: number; answer: HistoryAnswer | null };

/** What a person can do. */
export type Order =
  | { do: "stop"; run: RunId }
  | { do: "front"; run: RunId }
  | { do: "pause" }
  | { do: "go-on" };

/** From the page. */
export type FromPage =
  | { type: "key"; key: string }
  | { type: "watch"; run: RunId | null }
  | { type: "order"; order: number; what: Order }
  /** A new question takes the place of the one before, which may get no answer. */
  | { type: "look"; question: number; at: HistoryQuestion };

/** Why the service closed it, besides `closeCodes` of the protocol. */
export const pageCloseCodes = {
  /** No key, or a wrong one: the service is another one than that which the page was opened from. */
  wrongKey: 4101,
  /** It took too long to take what was sent. */
  tooSlow: 4102,
} as const;
