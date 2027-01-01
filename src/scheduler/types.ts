// What the scheduler is asked and what it answers. The service, the costs, the bridge and the dashboard build on it.
// Times are milliseconds as in `Date.now()`, and everything here can be kept as JSON.

/** The number of a run in the database. */
export type RunId = number;

/** `long` leaves room for an ordinary one, `alone` runs with nothing beside it. */
export type Kind = "ordinary" | "long" | "alone";

/** What a run is expected to take. Where these numbers come from isn't the scheduler's business. */
export interface Cost {
  /** Logical processors in use, on average. */
  processors: number;
  /** Memory at its peak. */
  memoryGiB: number;
  ms: number;
}

export interface WaitingRun {
  id: RunId;
  kind: Kind;
  expected: Cost;
  askedAt: number;
  /** When a person moved it to the front. The last one moved is the first. */
  movedToFrontAt?: number | null;
  /** When it first got the reservation: `since` of `Reservation`, kept with the run. */
  reservedAt?: number | null;
}

export interface RunningRun {
  id: RunId;
  kind: Kind;
  expected: Cost;
  /** The `now` of the call that started it. */
  startedAt: number;
  /** In use now by its whole process tree. 0 until it is measured: then all it may need is kept for it. */
  memoryGiB: number;
  /** What `overuse` says of it. Missing or 0: then it counts as expected. */
  processors?: number;
  /** `passed` of `Start`, kept with the run. */
  passed?: boolean;
  /** Its place in the older queue, if it has one. */
  place?: number | null;
}

export interface Computer {
  /** Logical processors. */
  processors: number;
  /** Really free now, whoever uses the rest. Not measured before the memory of the runs: what they took since would be promised twice. */
  freeMemoryGiB: number;
}

/** The places of the older queue, which count beside all other rules while the bridge is on. Each run takes one. */
export interface Places {
  count: number;
  /**
   * Somebody in the older queue wants to be alone. Then nobody takes the first place, and the others only if
   * `isSecondFree`, and for as long as the first one is taken.
   */
  othersWantAll: { isSecondFree: boolean } | null;
  /** Why its files can't be used just now. */
  trouble: string | null;
}

export interface Question {
  now: number;
  computer: Computer;
  running: readonly RunningRun[];
  waiting: readonly WaitingRun[];
  /** Nothing starts: a person paused the queue, or the service has just begun and looks for runs that still live. */
  hold?: "paused" | "beginning" | null;
  /** With the bridge on. Then those of the older queue are among `running`, with numbers below 0. */
  places?: Places | null;
}

/**
 * The reservation is carried by two facts that are kept with the runs, and not by the moment itself:
 * `since` with the run that waits, as `reservedAt`, and `passed` with each run that starts.
 * Each call works the moment out again as if those that passed weren't there, so they can't move it.
 * A service that restarts reads both from its database and goes on as before.
 */
export interface Decision {
  /** Start all of these now, in this order. */
  start: Start[];
  /** Of the first one that has to wait. Nobody has one while nothing may start. */
  reservation: Reservation | null;
  /** All others, the next one first. */
  waiting: Waiting[];
}

export interface Start {
  run: RunId;
  /** It went before a run that has the reservation. */
  passed: boolean;
  /** The place it takes in the older queue. One that is alone takes them all. */
  place?: number;
}

export interface Reservation {
  run: RunId;
  /** Keep this as `reservedAt` of the run, until it starts. */
  since: number;
  /** When enough others are expected to have ended. Those that pass must be expected to end by then. */
  start: number;
  /** Those that have to end first, the earliest first. Empty if only those that passed are in its way. */
  waitsFor: RunId[];
}

export interface Waiting {
  run: RunId;
  /** 1 is the next. */
  place: number;
  /** Everything that keeps it from starting now: at least one. */
  reasons: Reason[];
  /** If all goes as expected and nobody else comes. Unknown while nothing may start. */
  expectedStart: number | null;
}

export type Reason =
  | { type: "paused" }
  | { type: "beginning" }
  /** So little memory is really free that nothing new starts. */
  | { type: "low-memory"; freeGiB: number }
  /** The one that runs wants to be alone. */
  | { type: "alone-runs"; run: RunId }
  /** It wants to be alone, and this many run. */
  | { type: "wants-alone"; running: number }
  | { type: "processors"; needs: number; left: number }
  /** `leftGiB` is without what the running ones may still grow, and without what is always spared. */
  | { type: "memory"; needsGiB: number; leftGiB: number }
  /** It is long, and beside the other long ones no room would be left for an ordinary one. */
  | { type: "long-room" }
  /** It fits, but isn't expected to end before the reserved start of this run. */
  | { type: "reserved"; run: RunId; start: number }
  /** With the bridge on: as many run as the older queue has places. */
  | { type: "places"; count: number }
  /** It is long, so it may only take the first place of the older queue, and somebody has it. */
  | { type: "first-place" }
  /** Somebody in the older queue wants to be alone. */
  | { type: "older-wants-alone" }
  /** This run wants to be alone, and takes one place of the older queue after the other. */
  | { type: "alone-gathers"; run: RunId }
  | { type: "older-files"; why: string };
