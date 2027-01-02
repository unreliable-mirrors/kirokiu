import type { Decision, Question, RunId } from "../../src/scheduler/types.ts";
import { overuse, schedule } from "../../src/scheduler/schedule.ts";
import type { Rule, Scene } from "./simulator.ts";

/** Asks the scheduler, and keeps with each run what the service has to keep. */
export function ours(look?: (question: Question, decision: Decision) => void): Rule {
  const reservedAt = new Map<RunId, number>();
  const passed = new Set<RunId>();
  const over = new Map<RunId, number>();
  return ({ now, processors, freeMemoryGiB, running, waiting }) => {
    for (const { id, expected, processors } of running) over.set(id, overuse(expected.processors, processors, over.get(id) ?? 0));
    const question: Question = {
      now,
      computer: { processors, freeMemoryGiB },
      running: running.map((run) => ({ ...run, processors: over.get(run.id)!, passed: passed.has(run.id) })),
      waiting: waiting.map((run) => ({ ...run, reservedAt: reservedAt.get(run.id) ?? null })),
    };
    const decision = schedule(question);
    look?.(question, decision);
    if (decision.reservation) reservedAt.set(decision.reservation.run, decision.reservation.since);
    for (const start of decision.start) if (start.passed) passed.add(start.run);
    return decision.start.map(({ run }) => run);
  };
}

/**
 * The older queue's fixed places, as "The old lock files" in the architecture tells it. There each waiting run looks
 * for a file by itself every few seconds, so who gets a free one is chance. Here it is the one that came first
 * unless `turns` shuffles them, and nobody loses time between two looks.
 */
export function fixedPlaces(turns: (waiting: Scene["waiting"]) => Scene["waiting"] = (waiting) => waiting): Rule {
  /** Who has `slot-1.lock`, `slot-2.lock` and so on. */
  let slots: (RunId | null)[] | undefined;
  /** Who has `wants-all.lock`. */
  let wantsAll: RunId | null = null;

  return ({ processors, memoryGiB, running, waiting }) => {
    slots ??= new Array(Math.max(1, Math.floor(Math.min(processors / 4, memoryGiB / 6)))).fill(null);
    const alive = new Set([...running, ...waiting].map(({ id }) => id));
    for (const [i, owner] of slots.entries()) if (owner !== null && !alive.has(owner)) slots[i] = null;

    const started: RunId[] = [];
    for (const run of turns(waiting)) {
      if (run.kind === "alone") {
        wantsAll ??= run.id;
        if (wantsAll !== run.id) continue;
        // In order: it waits for the first before it takes the second, and keeps what it has.
        for (let i = 0; i < slots.length && (slots[i] === null || slots[i] === run.id); i++) slots[i] = run.id;
        if (!slots.every((owner) => owner === run.id)) continue;
        wantsAll = null;
        started.push(run.id);
        continue;
      }
      const usable = (i: number) => {
        if (slots![i] !== null) return false;
        if (wantsAll === null) return true;
        return i > 0 && slots![0] !== null && slots![0] !== wantsAll;
      };
      const free = slots.findIndex((_, i) => (run.kind === "long" ? i === 0 : true) && usable(i));
      if (free < 0) continue;
      slots[free] = run.id;
      started.push(run.id);
    }
    return started;
  };
}
