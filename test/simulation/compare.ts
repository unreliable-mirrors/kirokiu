// The same days by the scheduler and by the older rule of fixed places. To see the numbers:
//   bun test/simulation/compare.ts [minutes between two runs, 5 if left out] [number of seeds, 10 if left out]

import type { Kind } from "../../src/scheduler/types.ts";
import { day, workstation } from "./day.ts";
import { fixedPlaces, ours } from "./rules.ts";
import { minutes, simulate, type Outcome, type Plan } from "./simulator.ts";

export interface Compared {
  seed: number;
  plans: Plan[];
  ours: Outcome;
  older: Outcome;
}

export function compare(seed: number, gapMinutes: number): Compared {
  const plans = day(seed, minutes(gapMinutes));
  const tick = minutes(0.5);
  return {
    seed,
    plans,
    ours: simulate(workstation, plans, ours(), tick),
    older: simulate(workstation, plans, fixedPlaces(), tick),
  };
}

const hours = (ms: number) => ms / minutes(60);

/** From asking to the end, of all runs together. */
const untilDone = ({ runs }: Outcome) => runs.reduce((sum, { at, endedAt }) => sum + endedAt - at, 0);

const sum = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0);

if (import.meta.main) {
  const gap = Number(process.argv[2] ?? 5);
  const days = Array.from({ length: Number(process.argv[3] ?? 10) }, (_, i) => compare(i + 1, gap));
  const row = (name: string, each: (outcome: Outcome) => string, { ours, older }: Compared) =>
    `${name}: ${each(ours)} against ${each(older)}`;
  console.log(`A run every ${gap} minutes. First the scheduler, then the older rule.`);
  for (const one of days) {
    console.log(
      `seed ${one.seed}, ${one.plans.length} runs`,
      row("| hours waited", (o) => hours(o.waitedMs).toFixed(1), one),
      row("| hours from asking to the end", (o) => hours(untilDone(o)).toFixed(1), one),
      row("| processors used", (o) => `${(o.processorsUsed * 100).toFixed(0)}%`, one),
      row("| least memory free", (o) => `${o.lowestFreeGiB.toFixed(1)} GiB`, one),
    );
  }
  for (const [name, of] of [["waited", (o: Outcome) => o.waitedMs], ["from asking to the end", untilDone]] as const) {
    const [a, b] = [sum(days.map(({ ours }) => of(ours))), sum(days.map(({ older }) => of(older)))];
    console.log(`In all, hours ${name}: ${hours(a).toFixed(1)} against ${hours(b).toFixed(1)}`);
  }
  console.log(`Less waiting on ${days.filter(({ ours, older }) => ours.waitedMs < older.waitedMs).length} of ${days.length} days`);

  const groups: [string, (plan: Plan) => boolean][] = [
    ["small", ({ kind, real }) => kind === "ordinary" && real.processors < 4],
    ["middle", ({ kind, real }) => kind === "ordinary" && real.processors >= 4 && real.processors < 8.5],
    ["big", ({ kind, real }) => kind === "ordinary" && real.processors >= 8.5],
    ...(["long", "alone"] satisfies Kind[]).map((kind): [string, (plan: Plan) => boolean] => [kind, (plan) => plan.kind === kind]),
  ];
  for (const [name, belongs] of groups) {
    const waits = (of: (one: Compared) => Outcome) => {
      const all = days.flatMap((one) => of(one).runs.filter(belongs).map(({ waitedMs }) => waitedMs / minutes(1)));
      return `${(sum(all) / all.length).toFixed(1)} on average, ${Math.max(...all).toFixed(0)} at most`;
    };
    console.log(`${name}, minutes waited: ${waits((one) => one.ours)}, against ${waits((one) => one.older)}`);
  }
}
