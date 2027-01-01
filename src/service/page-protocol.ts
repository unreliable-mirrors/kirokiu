// What the dashboard and the service say to each other, over one WebSocket. Each message is one JSON text.

import type { RunId } from "../scheduler/types.ts";
import type { OlderQueue, OneRun, RunningView, WaitingView } from "./protocol.ts";

/** What a person may want to look at. */
export type Flag =
  | { type: "silent"; since: number }
  /** A `hold`, whose output nobody here sees. */
  | { type: "idle"; since: number }
  | { type: "late" }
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
  | { type: "done"; order: number; trouble: string | null };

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
  | { type: "order"; order: number; what: Order };

/** Why the service closed it, besides `closeCodes` of the protocol. */
export const pageCloseCodes = {
  /** No key, or a wrong one: the service is another one than that which the page was opened from. */
  wrongKey: 4101,
  /** It took too long to take what was sent. */
  tooSlow: 4102,
} as const;
