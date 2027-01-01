import type { Cost, Kind } from "../../src/scheduler/types.ts";
import { Random } from "./random.ts";
import { minutes, type Machine, type Plan } from "./simulator.ts";

/** A computer as many developers have. By the older rule it has 4 places. */
export const workstation: Machine = { processors: 16, memoryGiB: 64, others: () => 12 };

interface Sort {
  kind: Kind;
  cost: Cost;
  /** How many of them there are among 100 runs. */
  share: number;
}

const sort = (share: number, processors: number, memoryGiB: number, ms: number, kind: Kind = "ordinary"): Sort => ({
  kind,
  cost: { processors, memoryGiB, ms },
  share,
});

/** Made up, but of the kinds that agents start: many small ones, some heavy ones, few long ones and few alone. */
const sorts: Sort[] = [
  sort(22, 1.2, 1, minutes(1.5)),
  sort(20, 2, 2, minutes(3)),
  sort(18, 3, 2.5, minutes(6)),
  sort(14, 5, 5, minutes(8)),
  sort(10, 7, 8, minutes(12)),
  sort(6, 10, 14, minutes(20)),
  sort(3, 2, 18, minutes(15)),
  sort(3, 3, 3, minutes(120), "long"),
  sort(1.5, 6, 6, minutes(60), "long"),
  sort(2.5, 4, 3, minutes(5), "alone"),
];

/** What the architecture counts for a sort that isn't known yet. */
const unknown: Cost = { processors: 4, memoryGiB: 6, ms: minutes(10) };

/** 24 hours, in which a run comes every `gap` on average. The first 3 of each sort are unknown. */
export function day(seed: number, gap: number): Plan[] {
  const random = new Random(seed);
  const all = sorts.reduce((sum, { share }) => sum + share, 0);
  const seen = new Map<Sort, number>();
  const plans: Plan[] = [];
  for (let at = random.gap(gap); at < minutes(24 * 60); at += random.gap(gap)) {
    let pick = random.between(0, all);
    const sort = sorts.find(({ share }) => (pick -= share) < 0) ?? sorts[0]!;
    const before = seen.get(sort) ?? 0;
    seen.set(sort, before + 1);
    const { processors, memoryGiB, ms } = sort.cost;
    plans.push({
      id: plans.length + 1,
      at: Math.round(at),
      kind: sort.kind,
      expected: before < 3 ? unknown : { processors, memoryGiB: memoryGiB * 1.1, ms },
      real: {
        processors: processors * random.factor(0.15),
        memoryGiB: memoryGiB * random.factor(0.1),
        ms: Math.round(ms * random.factor(0.35)),
      },
    });
  }
  return plans;
}
