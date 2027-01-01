// What `kirokiu queue` shows: in words, and as JSON.

import type { Reason } from "./scheduler/types.ts";
import type { QueueView, RunningView, WaitingView } from "./service/protocol.ts";
import { clock, duration, reasonInWords, startInWords } from "./words.ts";

/** Each part is a list of lines. Another part goes here, such as who has a place without being a run. */
export function queueInWords(view: QueueView): string {
  const parts = [
    view.beginning ? ["The service has just started: nobody new goes for a few seconds."] : [],
    view.running.map((run) => runningInWords(run, view.now)),
    view.waiting.map((run) => waitingInWords(run, view.now)),
  ];
  if (view.running.length + view.waiting.length === 0) parts.push(["Nothing runs, and nothing waits."]);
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

type Shown = RunningView | WaitingView;

const title = ({ id, name, project, kind }: Shown) =>
  `run ${id} "${oneLine(name)}" of ${oneLine(project)}${kind === "ordinary" ? "" : ` (--${kind})`}`;

/** Who asked, or else the folder, which mostly tells it too. */
const origin = ({ requester, folder }: Shown) => (requester === null ? `In ${oneLine(folder)}` : `Asked by ${oneLine(requester)}`);

/** A name may hold anything, and must not look like another line or do something to a terminal. */
function oneLine(text: string): string {
  const most = 100;
  const clean = text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ");
  return clean.length > most ? `${clean.slice(0, most)}…` : clean;
}

/**
 * `kirokiu queue --json`. The README promises it to programs: something may be added, but nothing may be renamed, left
 * out or change its meaning. So it isn't simply what the service sends.
 */
export function queueAsJson({ now, beginning, running, waiting }: QueueView) {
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
