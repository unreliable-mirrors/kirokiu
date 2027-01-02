// The plain words for what the queue decides: for `run`, `queue` and the dashboard. Nothing here needs more than a
// browser has.

import type { Reason } from "./scheduler/types.ts";
import type { Flag } from "./service/page-protocol.ts";
import type { EndedView, EndState, OlderHolder, OlderQueue } from "./service/protocol.ts";

/** A name may hold anything, and must not look like another line, turn around what follows or do something to a terminal. */
export const clean = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ");

export function oneLine(text: string, most = 100): string {
  const line = clean(text);
  return line.length > most ? `${line.slice(0, most)}…` : line;
}

export const pauseInWords = (since: number) =>
  `A person paused the queue at ${clock(since)}. What runs goes on, and nothing new starts until a person lets it go on.`;

/** What a person may want to look at. Nothing is stopped for it. */
export function flagInWords(flag: Flag, now: number): string {
  switch (flag.type) {
    case "silent":
      return `no output and no processor use for ${duration(now - flag.since)}`;
    case "idle":
      return `no processor use for ${duration(now - flag.since)}`;
    case "late":
      return "more than twice the expected time";
    case "processors":
      return `it uses far more processors than expected, so it counts for ${amount(flag.countsFor)} and not for ${amount(flag.expected)}`;
    case "memory":
      return `it took up to ${amount(flag.peakGiB)} GiB of memory, and ${amount(flag.expectedGiB)} were expected`;
  }
}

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
      // Measured ones are rarely whole: nobody is to read that 4 are needed, and 4 are left.
      return `it needs ${amount(reason.needs, Math.ceil)} processors, and ${amount(reason.left, Math.floor)} are left`;
    case "memory":
      return `it needs ${amount(reason.needsGiB)} GiB of memory, and ${amount(reason.leftGiB)} are left`;
    case "long-room":
      return "beside the other long runs it would leave no room for an ordinary one";
    case "reserved":
      return `it may take longer than until ${clock(reason.start)}, when run ${reason.run} is to start`;
    case "places":
      return reason.count === 1
        ? "the only place that the older queue allows on this computer is taken"
        : `all ${reason.count} places that the older queue allows on this computer are taken`;
    case "first-place":
      return "long runs may only take the first place of the older queue, and it is taken";
    case "older-wants-alone":
      return "somebody in the older queue wants the computer for itself";
    case "alone-gathers":
      return `run ${reason.run} is to have the computer for itself next`;
    case "older-files":
      return `the lock files of the older queue can't be used (${reason.why})`;
  }
}

/** One that has a place by the older way, or wants all. `now` is that of the view. */
export function olderInWords({ place, label, since }: OlderHolder, now: number): string {
  const who = label || "somebody";
  const time = duration(now - since);
  return place === null
    ? `${who}, in the older queue, has wanted the computer for itself for ${time}`
    : `${who}, at place ${place} of the older queue for ${time}`;
}

/** What is wrong with the bridge, in whole sentences. `ownFolder` is where who looks would look, if it is another. */
export function olderTroubles({ folder, trouble }: OlderQueue, ownFolder: string | null): string[] {
  const troubles: string[] = [];
  if (trouble) {
    const then = trouble.goesWithout
      ? "Runs go on without them, and the older queue doesn't know of them"
      : "Nothing starts for now";
    troubles.push(`The lock files of the older queue can't be used: ${trouble.why}. ${then}.`);
  }
  if (ownFolder !== null) {
    troubles.push(`The service looks for the older queue in ${folder}, but from here it is in ${ownFolder}. They don't know of each other.`);
  }
  return troubles;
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
export const amount = (value: number, round = Math.round) => String(round(Number((value * 10).toFixed(3))) / 10);

/** 90 seconds are `1 min 30 s`, and 60 are `1 min`. */
const inTwo = (value: number, big: string, small: string) =>
  `${Math.floor(value / 60)} ${big}${value % 60 ? ` ${value % 60} ${small}` : ""}`;

/** As exact as it is worth to know: `4.2 s`, `3 min 20 s`, `1 h 5 min`. */
export function exactTime(ms: number): string {
  if (ms < 9_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 10) return inTwo(seconds, "min", "s");
  return minutes < 60 ? `${minutes} min` : inTwo(minutes, "h", "min");
}
