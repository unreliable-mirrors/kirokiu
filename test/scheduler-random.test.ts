import { expect, test } from "bun:test";
import type { Kind } from "../src/scheduler/types.ts";
import { Random } from "./simulation/random.ts";
import { referee } from "./simulation/referee.ts";
import { ours } from "./simulation/rules.ts";
import { minutes, simulate, type Machine, type Plan } from "./simulation/simulator.ts";

/** Anything goes: small and large computers, runs that are too big for them, and expectations that are far off. */
function anything(seed: number): { machine: Machine; plans: Plan[] } {
  const random = new Random(seed);
  const pick = <T>(from: readonly T[]) => from[Math.floor(random.next() * from.length)]!;
  const processors = pick([2, 4, 8, 12, 16, 32]);
  const memoryGiB = pick([4, 8, 16, 32, 64]);
  // What other programs use goes up and down.
  const [least, swing, pace] = [memoryGiB * 0.1, memoryGiB * random.between(0, 0.3), minutes(random.between(5, 60))];
  const machine: Machine = { processors, memoryGiB, others: (now) => least + swing * (1 + Math.sin(now / pace)) };

  const gap = minutes(random.between(0.5, 8));
  let at = 0;
  const plans = Array.from({ length: 60 }, (_, i): Plan => {
    if (!random.chance(0.3)) at += Math.round(random.gap(gap));
    const kind: Kind = random.chance(0.08) ? "alone" : random.chance(0.15) ? "long" : "ordinary";
    const expected = {
      processors: random.chance(0.05) ? processors * 1.5 : random.between(0.1, processors * 0.7),
      memoryGiB: random.chance(0.05) ? memoryGiB * 1.5 : random.between(0.1, memoryGiB * 0.5),
      ms: minutes(kind === "long" ? random.between(20, 180) : random.between(0.2, 20)),
    };
    return {
      id: i + 1,
      at,
      kind,
      expected,
      real: {
        processors: expected.processors * random.factor(0.4),
        memoryGiB: expected.memoryGiB * random.factor(0.4),
        ms: Math.ceil(expected.ms * random.factor(0.7)),
      },
      ...(random.chance(0.05) && { moved: at + Math.round(random.gap(minutes(10))) }),
      // What it uses goes up and down, from nearly nothing to far more than expected.
      ...(random.chance(0.5) && {
        swing: {
          everyMs: Math.ceil(minutes(random.between(0.5, 15))),
          factors: Array.from({ length: 5 }, () => random.between(0.05, 4)),
        },
      }),
    };
  });
  return { machine, plans };
}

// One that fails says its seed in its name. To repeat only that one: bun test scheduler-random -t "seed 7:"
test.each(Array.from({ length: 150 }, (_, i) => i + 1))(
  "seed %d: with a random queue everybody gets to run, and no limit is broken",
  (seed) => {
    const { machine, plans } = anything(seed);
    const { runs } = simulate(machine, plans, ours(referee()), minutes(5));
    expect(runs.map(({ id }) => id)).toEqual(plans.map(({ id }) => id));
  },
);
