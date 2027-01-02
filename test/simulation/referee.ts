// Watches a simulation and knows the rules by itself, from the architecture: nothing here comes from the scheduler,
// so that a mistake in it can't hide itself.

import type { Decision, Question, RunId, RunningRun, WaitingRun } from "../../src/scheduler/types.ts";

const spareGiB = 2;
const place = { processors: 4, memoryGiB: 6 };
const rounding = 1e-3;

/** Throws at the first rule that is broken. Use one for each simulation. */
export function referee(): (question: Question, decision: Decision) => void {
  /** For each run that has had the reservation: all that ran when it got it. Only these may keep it waiting. */
  const inItsWay = new Map<RunId, Set<RunId>>();
  let holder: RunId | undefined;

  return ({ now, computer, running, waiting, hold }, decision) => {
    const broken = (rule: string): never => {
      throw new Error(`${rule}\n${JSON.stringify({ now, computer, running, waiting, decision })}`);
    };
    const started = decision.start.map(({ run }) => waiting.find(({ id }) => id === run) ?? broken("Only who waits starts"));
    const ids = new Set(started.map(({ id }) => id));
    if (ids.size < started.length) broken("Nobody starts twice");

    const closed = Boolean(hold) || computer.freeMemoryGiB < 1;
    if (closed && started.length > 0) broken("Nothing starts while the queue is held or memory is low");
    if (!closed && running.length === 0 && waiting.length > 0 && started.length === 0) {
      broken("With nothing running, somebody starts");
    }

    const all: RunningRun[] = [...running, ...started.map((run) => ({ ...run, startedAt: now, memoryGiB: 0 }))];
    const sum = (of: (run: (typeof all)[number]) => number, runs = all) => runs.reduce((total, run) => total + of(run), 0);
    const mayGrow = (run: (typeof all)[number]) => Math.max(0, run.expected.memoryGiB - run.memoryGiB);
    const counts = (run: (typeof all)[number]) => Math.max(run.expected.processors, run.processors ?? 0);
    if (started.length > 0 && all.length > 1) {
      if (all.some(({ kind }) => kind === "alone")) broken("Nothing runs beside one that is alone");
      if (sum(counts) > computer.processors + rounding) broken("Processors are promised once");
      if (sum(mayGrow) > computer.freeMemoryGiB - spareGiB + rounding) broken("Memory is promised once");
    }
    const long = all.filter(({ kind }) => kind === "long");
    if (long.length > 1 && started.some(({ kind }) => kind === "long")) {
      const others = all.filter(({ kind }) => kind !== "long");
      const memoryLeft = computer.freeMemoryGiB + sum((run) => run.memoryGiB, others) - sum(mayGrow, long) - spareGiB;
      if (sum(counts, long) + place.processors > computer.processors + rounding) {
        broken("Long ones leave processors for an ordinary one");
      }
      if (memoryLeft < place.memoryGiB - rounding) broken("Long ones leave memory for an ordinary one");
    }

    const left = waiting.filter(({ id }) => !ids.has(id));
    if (left.length !== decision.waiting.length) broken("Everyone who waits is told why, once");
    for (const [i, told] of decision.waiting.entries()) {
      if (!left.some(({ id }) => id === told.run) || told.place !== i + 1) broken("Everyone who waits has a place");
      if (told.reasons.length === 0) broken("Everyone who waits is told why");
      if (told.reasons.some((reason) => reason.type === "processors" && !(reason.left >= 0 && reason.left < reason.needs))) {
        broken("Nobody is told that fewer than no processors are left, or enough of them");
      }
      if (closed ? told.expectedStart !== null : !(told.expectedStart! >= now && told.expectedStart! < Infinity)) {
        broken("Everyone who waits is told when");
      }
    }

    if (closed) return;
    const front = decision.reservation?.run;
    if ((front === undefined) !== (left.length === 0)) broken("Somebody has the reservation while anybody waits");
    if (holder !== undefined && front !== holder) {
      const had = left.find(({ id }) => id === holder);
      if (had && !before(waiting.find(({ id }) => id === front)!, had)) broken("Who has the reservation keeps it");
    }
    for (const run of waiting) {
      const ran = inItsWay.get(run.id);
      for (const other of started) if (ran && before(other, run)) ran.add(other.id);
    }
    if (front !== undefined) {
      const ran = inItsWay.get(front) ?? new Set(all.map(({ id }) => id));
      inItsWay.set(front, ran);
      if (started.some(({ id }) => !ran.has(id)) && !all.some(({ id }) => ran.has(id))) {
        broken("Nobody passes once all that were in the way have ended");
      }
    }
    holder = front;
  };
}

/** Whether one comes before another whatever the other has waited: a person moved it, or it is alone. */
function before(one: WaitingRun, other: WaitingRun): boolean {
  if (one.movedToFrontAt != null) return other.movedToFrontAt == null || one.movedToFrontAt > other.movedToFrontAt;
  if (one.kind !== "alone" || other.movedToFrontAt != null) return false;
  return other.kind !== "alone" || one.askedAt <= other.askedAt;
}
