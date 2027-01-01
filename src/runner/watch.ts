// Looks again and again at what somebody uses, and tells it. Whatever goes wrong with that never reaches the run.

import { availableParallelism } from "node:os";
import type { TreeUse } from "../platform/tree-use.ts";
import type { Use } from "../service/protocol.ts";

const everyMs = 2_000;
/** Short runs have to be seen too, so the first looks come sooner: after 0.1, 0.3, 0.7 and 1.5 s. */
const firstMs = 100;
/** The most of one processor that looking may take. Half of what is allowed, as telling it costs something too. */
const mostShare = 0.005;

/**
 * How long to wait after a look that took this much processor time. On Linux it grows with the memory in use. The first
 * looks cost more than the later ones, and that doesn't put them off.
 */
export const pauseAfter = (lastPauseMs: number, costMs: number): number =>
  2 * lastPauseMs < everyMs ? 2 * lastPauseMs : Math.max(everyMs, costMs / mostShare);

/** Returns what stops it, after a last look. */
export function watch(look: () => TreeUse, report: (use: Use) => void): () => void {
  let toldAt = performance.now();
  let toldSeconds = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Returns what it cost. */
  const tell = (): number => {
    const before = process.cpuUsage();
    try {
      const use = look();
      const now = performance.now();
      const seconds = Math.max(0.001, (now - toldAt) / 1000);
      // The time of children may come all at once when they end.
      const processors = Math.min((use.processorSeconds - toldSeconds) / seconds, availableParallelism());
      [toldAt, toldSeconds] = [now, use.processorSeconds];
      report({ ...use, processors: Math.max(0, processors) });
    } catch {
      // The next look may do better.
    }
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1000;
  };
  const wait = (ms: number): void => {
    timer = setTimeout(() => wait(pauseAfter(ms, tell())), ms);
  };
  wait(firstMs);
  return () => {
    clearTimeout(timer);
    tell();
  };
}
