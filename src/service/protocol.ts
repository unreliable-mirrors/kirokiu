// What commands and the service say to each other. Both sides use this file, and nothing else is ever sent.
//
// Commands ask over HTTP. A runner (`run` and `hold`) also keeps a WebSocket open for as long as it has or wants a
// turn, and each message on it is one JSON text. Every request carries the token of `service.json`.

import type { ProcessId } from "../platform/process.ts";
import type { Cost, Kind, Reason, RunId } from "../scheduler/types.ts";

/**
 * Raise it when an older side would misunderstand a message. A new message, or a new property that may be missing,
 * needs no new number: both sides ignore what they don't know.
 */
export const protocol = 1;

/** Runners go on with the code that they began with, so a new service still meets older ones. */
export const oldestProtocol = 1;

export const paths = {
  /** GET: `ServiceStatus`. */
  status: "/status",
  /** POST `Hello`: `Welcome`. The first thing that a command says. */
  hello: "/hello",
  /** GET: `QueueView`. */
  queue: "/queue",
  /** GET, with `?id=<id>`: `RunAnswer`. */
  run: "/run",
  /** POST: `TicketAnswer`, for the browser. GET, with `?ticket=<ticket>`: `TicketUse`. */
  ticket: "/ticket",
  /** POST: the service ends. Runs go on. */
  stop: "/stop",
  /** The WebSocket of a runner. */
  runner: "/runner",
} as const;

/** More than any message that the client makes: see `clip` there. */
export const maxMessageBytes = 256 * 1024;

/** Why the service closed a WebSocket. */
export const closeCodes = {
  /** It ends, and another one is probably about to start. */
  ending: 4001,
  /** It didn't understand the message. */
  badMessage: 4002,
  /** It failed. The runner connects again and says everything once more. */
  failed: 4003,
} as const;

export interface Hello {
  protocol: number;
  version: string;
}

export interface Welcome {
  /**
   * - `welcome`: go on.
   * - `restarting`: the service is older than the command, or than what is installed now. It ends: start another.
   * - `too-old`: the service no longer understands this command.
   */
  answer: "welcome" | "restarting" | "too-old";
}

/** See `pages.ts`. */
export interface TicketAnswer {
  ticket: string;
}

export interface TicketUse {
  /** A browser has come with it. */
  isUsed: boolean;
}

export interface ServiceStatus {
  pid: number;
  version: string;
  protocol: number;
  startedAt: number;
  running: number;
  waiting: number;
  /** It has just begun, and grants nothing yet. */
  beginning: boolean;
}

/** What a run is, as its runner tells it. */
export interface TurnRequest {
  project: string;
  name: string;
  /** Only to show it. The service never runs anything. */
  command: string[];
  folder: string;
  branch: string | null;
  commit: string | null;
  /** Who asks for it. */
  requester: string | null;
  kind: Kind;
  /** How much there is to do: `--work`. */
  work: number | null;
  /** It is a `hold`: the work is done by a program that isn't kirokiu's to end. */
  hold: boolean;
}

/** What a runner measured over its whole process tree. */
export interface Use {
  /** Logical processors in use, on average since the last report. */
  processors: number;
  memoryGiB: number;
  /** The most at once since the run began. Older runners don't tell it. */
  peakMemoryGiB?: number;
  /** Processor time since the run began. */
  processorSeconds: number;
}

export interface Ending {
  /** `stopped`: somebody stopped it, or gave up waiting. */
  result: "passed" | "failed" | "stopped";
  exitCode: number | null;
}

/** From a runner. */
export type RunnerMessage =
  /**
   * The first message of each connection. A runner that connects again sends the same with what it has by now, so the
   * service can go on from there, and a run is neither lost nor started twice.
   */
  | {
      type: "ask";
      /** Made by the runner, and never used for another run. It tells the service that this is the same run again. */
      key: string;
      request: TurnRequest;
      process: ProcessId;
      askedAt: number;
      /** The number that the run has already, if it was told. */
      id: RunId | null;
      /** When the turn was granted, if the runner has heard of it: then the command may be running. */
      grantedAt: number | null;
    }
  | ({ type: "use" } & Use)
  | ({ type: "end" } & Ending);

/** To a runner. */
export type ServiceMessage =
  /** Sent whenever something in it changes. */
  | {
      type: "waiting";
      id: RunId;
      /** 1 is the next. */
      place: number;
      reasons: Reason[];
      expectedStart: number | null;
    }
  /** It may come again after a new connection, for the same turn. */
  | { type: "granted"; id: RunId; grantedAt: number }
  /** A person wants its end. The runner ends it as if it had got a signal. Older ones don't know it, and go on. */
  | { type: "stop"; id: RunId }
  /** The end is written down. */
  | { type: "ended"; id: RunId };

interface RunView {
  id: RunId;
  project: string;
  name: string;
  command: string[];
  folder: string;
  branch: string | null;
  requester: string | null;
  kind: Kind;
  askedAt: number;
  expected: Cost;
  /** It is a `hold`: it has no output here, and nobody but its caller can end its work. */
  hold: boolean;
  /** When a person asked for its end on the dashboard. */
  stoppingSince: number | null;
}

export interface RunningView extends RunView {
  startedAt: number;
  /** As the scheduler reckons: one that is late is expected to need more. */
  expectedEnd: number;
  /** In use now. Null until it is measured. */
  processors: number | null;
  memoryGiB: number | null;
  measuredAt: number | null;
  /** The processors that it counts for, if that is more than expected: see `overuse`. */
  countsFor: number | null;
  /** The most that it had at once. */
  peakMemoryGiB: number | null;
}

export interface WaitingView extends RunView {
  /** Null while its runner isn't connected, which is only for a moment after the service started again. */
  place: number | null;
  reasons: Reason[];
  expectedStart: number | null;
}

export interface QueueView {
  now: number;
  beginning: boolean;
  /** When a person paused the queue, or null. */
  pausedSince: number | null;
  /** The first that started is the first. */
  running: RunningView[];
  /** The next one first. */
  waiting: WaitingView[];
  /** Missing while the bridge is off. */
  older?: OlderQueue;
}

/** The older queue, as the bridge sees it. */
export interface OlderQueue {
  folder: string;
  places: number;
  /** Not ours: those have files too, but are in `running`. */
  holders: OlderHolder[];
  /** Its files can't be used. At first nothing starts then, and after 30 s runs go on without them. */
  trouble: { why: string; goesWithout: boolean } | null;
}

export interface OlderHolder {
  /** Null for the one that wants them all. It may have some already. */
  place: number | null;
  /** As it calls itself. */
  label: string;
  pid: number;
  since: number;
}

/** `lost`: its runner was gone without a word. */
export type EndState = "passed" | "failed" | "stopped" | "lost";

export interface EndedView extends Omit<RunView, "stoppingSince"> {
  /** Null if it never had its turn. */
  startedAt: number | null;
  endedAt: number;
  /** As the runner told it. Null if it told none, as for one that is lost. */
  exitCode: number | null;
}

/** One run, whatever became of it. */
export type OneRun = (
  | ({ state: "waiting" } & WaitingView)
  | ({ state: "running" } & RunningView)
  | ({ state: EndState } & EndedView)
) & {
  /** Once it is gone, nothing is added to the log any more. */
  runner: ProcessId;
};

export interface RunAnswer {
  /** Null if there never was such a run. */
  run: OneRun | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown) => typeof value === "string";
const isAmount = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isWhole = (value: unknown) => isAmount(value) && Number.isSafeInteger(value);
const mayBeMissing = (rule: (value: unknown) => boolean) => (value: unknown) => value === undefined || rule(value);
const orNull = (rule: (value: unknown) => boolean) => (value: unknown) => value === null || rule(value);
const oneOf = (...values: unknown[]) => (value: unknown) => values.includes(value);
const isTexts = (value: unknown) => Array.isArray(value) && value.every(isText);
type Shape = Record<string, (value: unknown) => boolean>;
const has = (shape: Shape) => (value: unknown) =>
  isObject(value) && Object.entries(shape).every(([name, rule]) => rule(value[name]));

const requestShape: Record<keyof TurnRequest, (value: unknown) => boolean> = {
  project: isText,
  name: isText,
  command: isTexts,
  folder: isText,
  branch: orNull(isText),
  commit: orNull(isText),
  requester: orNull(isText),
  kind: oneOf("ordinary", "long", "alone"),
  work: orNull(isAmount),
  hold: oneOf(true, false),
};

const shapes: Record<RunnerMessage["type"], (value: unknown) => boolean> = {
  ask: has({
    key: (value) => isText(value) && value !== "",
    request: has(requestShape),
    process: has({ pid: isWhole, started: isText }),
    askedAt: isWhole,
    id: orNull((value) => isWhole(value) && value !== 0),
    grantedAt: orNull(isWhole),
  }),
  use: has({ processors: isAmount, memoryGiB: isAmount, processorSeconds: isAmount, peakMemoryGiB: mayBeMissing(isAmount) }),
  end: has({
    result: oneOf("passed", "failed", "stopped"),
    exitCode: orNull((value) => typeof value === "number" && Number.isSafeInteger(value)),
  }),
};

/** The message, `unknown` for a type of a later version, or null if it makes no sense. */
export function readRunnerMessage(text: string): RunnerMessage | "unknown" | null {
  const message = parseObject(text);
  if (!message || typeof message.type !== "string") return null;
  if (!Object.hasOwn(shapes, message.type)) return "unknown";
  return shapes[message.type as RunnerMessage["type"]](message) ? (message as unknown as RunnerMessage) : null;
}

export function readHello(text: string): Hello | null {
  const hello = parseObject(text);
  const right = has({ protocol: isWhole, version: isText })(hello);
  return right ? (hello as unknown as Hello) : null;
}

/** The object in this JSON text, or null if it holds anything else. */
export function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}
