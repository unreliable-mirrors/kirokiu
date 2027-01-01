// The plain words for what the queue decides: for `run`, `queue` and the dashboard. Nothing here needs more than a
// browser has.

import type { Reason } from "./scheduler/types.ts";
import type { EndedView, EndState } from "./service/protocol.ts";

/** Goes on after "it waits: " or after a comma. */
export function reasonInWords(reason: Reason): string {
  switch (reason.type) {
    case "paused":
      return "a person has paused the queue";
    case "beginning":
      return "the queue has just started, and lets nobody go for a few seconds";
    case "low-memory":
      return `only ${amount(reason.freeGiB)} GiB of memory are free on this computer`;
    case "alone-runs":
      return `run ${reason.run} has the computer for itself`;
    case "wants-alone":
      return `it wants the computer for itself, and ${reason.running === 1 ? "another run goes" : `${reason.running} others go`} on`;
    case "processors":
      return `it needs ${amount(reason.needs)} processors, and ${amount(reason.left)} are left`;
    case "memory":
      return `it needs ${amount(reason.needsGiB)} GiB of memory, and ${amount(reason.leftGiB)} are left`;
    case "long-room":
      return "beside the other long runs it would leave no room for an ordinary one";
    case "reserved":
      return `it may take longer than until ${clock(reason.start)}, when run ${reason.run} is to start`;
  }
}

/** When it is expected to start, from the time `now`. */
export function startInWords(expectedStart: number | null, now: number): string {
  if (expectedStart === null) return "not known yet";
  return `about ${clock(expectedStart)}, in ${duration(expectedStart - now)}`;
}

/** How a run ended. A full stop can follow. */
export function endInWords(run: Pick<EndedView, "id" | "startedAt" | "endedAt" | "exitCode"> & { state: EndState }): string {
  const { id, state, startedAt, endedAt, exitCode } = run;
  const after = startedAt === null ? "" : ` after ${duration(endedAt - startedAt)}`;
  switch (state) {
    case "passed":
      return `run ${id} passed${after}`;
    case "failed":
      return `run ${id} failed${after}${exitCode === null ? "" : `, with exit code ${exitCode}`}`;
    case "stopped":
      return startedAt === null ? `run ${id} gave up waiting, and never started` : `run ${id} was stopped${after}`;
    case "lost":
      return startedAt === null
        ? `run ${id} was ended by force while it waited, and never started`
        : `run ${id} was ended by force${after}, and nobody knows its result`;
  }
}

/** `14:05`, by the clock of this computer. */
export function clock(time: number): string {
  const date = new Date(time);
  return [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
}

export function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** One digit after the point, if it says anything. */
const amount = (value: number) => String(Math.round(value * 10) / 10);
