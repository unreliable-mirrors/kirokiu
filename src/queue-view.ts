// What `kirokiu queue` shows: in words, and as JSON.

import type { Reason } from "./scheduler/types.ts";
import type { OlderHolder, QueueView, RunningView, WaitingView } from "./service/protocol.ts";
import { clock, duration, olderInWords, olderTroubles, reasonInWords, startInWords } from "./words.ts";

/** Each part is a list of lines. `ownFolder` is that of `olderTroubles`. */
export function queueInWords(view: QueueView, ownFolder: string | null = null): string {
  const holders = view.older?.holders ?? [];
  const parts = [
    view.beginning ? ["The service has just started: nobody new goes for a few seconds."] : [],
    view.running.map((run) => runningInWords(run, view.now)),
    holders.map((holder) => olderInWords({ ...holder, label: oneLine(holder.label) }, view.now)),
    view.waiting.map((run) => waitingInWords(run, view.now)),
  ];
  if (view.running.length + view.waiting.length + holders.length === 0) parts.push(["Nothing runs, and nothing waits."]);
  parts.push(troublesOf(view, ownFolder));
  return `${parts.flat().join("\n")}\n`;
}

function runningInWords(run: RunningView, now: number): string {
  const { startedAt, expectedEnd, expected } = run;
  const isLate = now > startedAt + expected.ms;
  const rest = duration(expectedEnd - now);
  const end = isLate ? `longer than the ${duration(expected.ms)} expected, maybe ${rest} more` : `about ${rest} left`;
  return `${title(run)} runs since ${clock(startedAt)}, for ${duration(now - startedAt)}: ${end}. ${origin(run)}`;
}

function waitingInWords(run: WaitingView, now: number): string {
  if (run.place === null) return `${title(run)} waits, and is just coming back after a restart of the service. ${origin(run)}`;
  const why = run.reasons.map(reasonInWords).join(", and ");
  return `${title(run)} waits at place ${run.place}: ${why}. Expected start: ${startInWords(run.expectedStart, now)}. ${origin(run)}`;
}

const troublesOf = ({ older }: QueueView, ownFolder: string | null) => (older ? olderTroubles(older, ownFolder).map(clean) : []);

type Shown = RunningView | WaitingView;

const title = ({ id, name, project, kind }: Shown) =>
  `run ${id} "${oneLine(name)}" of ${oneLine(project)}${kind === "ordinary" ? "" : ` (--${kind})`}`;

/** The folder too, as two agents of one kind have the same name. */
const origin = ({ requester, folder }: Shown) => 
  requester === null ? `In ${oneLine(folder)}` : `Asked by ${oneLine(requester)}, in ${oneLine(folder)}`;

/** A name may hold anything, and must not look like another line or do something to a terminal. */
const clean = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ");

function oneLine(text: string): string {
  const most = 100;
  const line = clean(text);
  return line.length > most ? `${line.slice(0, most)}…` : line;
}

/**
 * `kirokiu queue --json`. The README promises it to programs: something may be added, but nothing may be renamed, left
 * out or change its meaning. So it isn't simply what the service sends.
 */
export function queueAsJson(view: QueueView, ownFolder: string | null = null) {
  const { now, beginning, running, waiting, older } = view;
  return {
    now,
    beginning,
    running: running.map((run) => ({
      ...common(run),
      startedAt: run.startedAt,
      expectedEnd: Math.round(run.expectedEnd),
      processors: run.processors,
      memoryGiB: run.memoryGiB,
    })),
    waiting: waiting.map((run) => ({
      ...common(run),
      place: run.place,
      reasons: run.reasons.map((reason: Reason) => ({ type: reason.type, text: reasonInWords(reason) })),
      expectedStart: run.expectedStart === null ? null : Math.round(run.expectedStart),
    })),
    older: older
      ? {
          folder: older.folder,
          places: older.places,
          holders: older.holders.map(({ place, label, pid, since }: OlderHolder) => ({
            place,
            label: clean(label),
            pid,
            since: Math.round(since),
          })),
          troubles: troublesOf(view, ownFolder),
        }
      : null,
  };
}

const common = ({ id, name, project, folder, branch, command, requester, kind, hold, askedAt, expected }: Shown) => ({
  id,
  name,
  project,
  folder,
  branch,
  command,
  requester,
  kind,
  hold,
  askedAt,
  expected: { processors: expected.processors, memoryGiB: expected.memoryGiB, ms: expected.ms },
});
