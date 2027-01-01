import { defineCommand } from "../command.ts";
import { exitCodes } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { lastRuns } from "../service/costs.ts";
import { readStatistics, type Known, type Measured, type SortStatistics } from "../service/statistics.ts";

/** Agents pay for every line. */
const mostSorts = 20;

export default defineCommand({
  name: "stats",
  summary: "shows what each sort of run costs",
  details: "With a name it tells more about the runs that are called so, in every project.",
  args: [{ name: "name", optional: true }],
  run({ args: [name] }) {
    const sorts = readStatistics(kirokiuHome(), name);
    if (sorts.length === 0) {
      console.log(name === undefined ? "No run has ended yet." : `No run called ${name} has ended yet.`);
      return name === undefined ? 0 : exitCodes.failed;
    }
    console.log(name === undefined ? overview(sorts) : sorts.map(details).join("\n\n"));
    return 0;
  },
});

function overview(sorts: readonly SortStatistics[]): string {
  const rows = sorts
    .slice(0, mostSorts)
    .map(({ project, name, runs, failed, ms, processors, memoryGiB, waitedMs }) => [
      project,
      name,
      String(runs),
      String(failed),
      ...[show(ms.usual, time), off(ms), show(processors.usual, amount), off(processors)],
      ...[show(memoryGiB.usual, gib), off(memoryGiB), show(waitedMs, time)],
    ]);
  const head = ["project", "name", "runs", "failed", "time", "off", "processors", "off", "peak memory", "off", "waited"];
  const widths = head.map((_, i) => Math.max(...[head, ...rows].map((row) => row[i]!.length)));
  const lines = [head, ...rows].map((row) => row.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd());
  const rest = sorts.length - mostSorts;
  if (rest > 0) lines.push(`and ${rest} more that ran longer ago`);
  lines.push(`The numbers are of the last ${lastRuns} runs at most; "off" is how far the expectation was from them.`);
  const hasLetGo = sorts.slice(0, mostSorts).some(({ letGo }) => letGo > 0);
  if (hasLetGo) lines.push('A hold that let go at once is in "runs" and "waited", and in no other number.');
  return lines.join("\n");
}

function details(sort: SortStatistics): string {
  const { project, name, runs, failed, letGo, lastAt, ms, msOfWork, processors, memoryGiB, waitedMs } = sort;
  const line = (what: string, known: Known | null, write: (value: number) => string, how: string, of?: Measured) => {
    if (!known) return `  ${what.padEnd(12)}not known yet`;
    const expected = of?.off ? `; the expectation was ${off(of)} off` : "";
    return `  ${what.padEnd(12)}${write(known.value)}, ${how} ${known.runs === 1 ? "1 run" : `${known.runs} runs`}${expected}`;
  };
  const idle = letGo > 0 ? `${letGo} let go at once and don't count, ` : "";
  return [
    `${project}, ${name}: ${runs} ended, ${failed} of them failed, ${idle}the last one on ${new Date(lastAt).toLocaleString("sv").slice(0, 16)}`,
    line("time", ms.usual, time, "the median of the last", ms),
    ...(msOfWork ? [line("for 1 work", msOfWork, time, "the median of the last")] : []),
    line("processors", processors.usual, amount, "the median of the last", processors),
    line("peak memory", memoryGiB.usual, gib, "the highest of the last", memoryGiB),
    line("waited", waitedMs, time, "the median of the last"),
  ].join("\n");
}

const show = (known: Known | null, write: (value: number) => string) => (known ? write(known.value) : "-");

function off({ off }: Measured): string {
  if (!off) return "-";
  const percent = Math.round(off.value * 100);
  return percent > 999 ? "over 999%" : `${percent}%`;
}

const amount = (value: number) => (value < 0.095 ? value.toFixed(2) : value.toFixed(1));
const gib = (value: number) => `${amount(value)} GiB`;

/** 90 seconds are `1 min 30 s`, and 60 are `1 min`. */
const inTwo = (value: number, big: string, small: string) =>
  `${Math.floor(value / 60)} ${big}${value % 60 ? ` ${value % 60} ${small}` : ""}`;

function time(ms: number): string {
  if (ms < 9_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 10) return inTwo(seconds, "min", "s");
  return minutes < 60 ? `${minutes} min` : inTwo(minutes, "h", "min");
}
