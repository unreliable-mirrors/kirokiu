// Makes up a past, to look at the history on the dashboard and to measure it:
//   bun scripts/make-history.ts <folder> [runs]   writes a new database there, for a service with that KIROKIU_HOME
// The names are nobody's. The same number of runs always gives the same past, up to now.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunState, Store } from "../src/service/database.ts";

const [second, minute, day] = [1_000, 60_000, 86_400_000];

interface MadeSort {
  project: string;
  name: string;
  /** How often it runs, against the others. */
  often: number;
  minutes: number;
  processors: number;
  memoryGiB: number;
  fails: number;
  kind?: "long" | "alone";
  hold?: boolean;
  work?: boolean;
  /** By how much it has grown at the end. */
  grows?: number;
}

const sorts: MadeSort[] = [
  { project: "a game", name: "test", often: 30, minutes: 4, processors: 5, memoryGiB: 3.2, fails: 0.14, grows: 1.9 },
  { project: "a game", name: "slow tests", often: 6, minutes: 22, processors: 7, memoryGiB: 6.5, fails: 0.1, kind: "long", grows: 1.4 },
  { project: "a game", name: "matches", often: 4, minutes: 14, processors: 10, memoryGiB: 4, fails: 0.03, work: true },
  { project: "a game", name: "build", often: 12, minutes: 1.5, processors: 6, memoryGiB: 2.1, fails: 0.06 },
  { project: "a shop", name: "test", often: 20, minutes: 2.2, processors: 3.5, memoryGiB: 2.4, fails: 0.18 },
  { project: "a shop", name: "browser tests", often: 7, minutes: 11, processors: 4, memoryGiB: 7.8, fails: 0.22 },
  { project: "a shop", name: "load test", often: 1, minutes: 30, processors: 12, memoryGiB: 9, fails: 0.05, kind: "alone" },
  { project: "a map", name: "tiles", often: 2, minutes: 48, processors: 8, memoryGiB: 11.5, fails: 0.04, kind: "long", grows: 1.25 },
  { project: "a map", name: "test", often: 9, minutes: 3, processors: 2.5, memoryGiB: 1.6, fails: 0.08, grows: 0.6 },
  { project: "a map", name: "gathered branches", often: 2, minutes: 16, processors: 3, memoryGiB: 4, fails: 0, hold: true },
  { project: "a compiler", name: "test", often: 10, minutes: 6, processors: 9, memoryGiB: 4.4, fails: 0.12 },
  { project: "a compiler", name: "fuzz", often: 1, minutes: 60, processors: 6, memoryGiB: 2.8, fails: 0.3, kind: "long" },
];
const requesters = ["agent one", "agent two", "agent three", "sam", "robin"];
const branches = ["main", "faster-start", "new-menu", "fix-rounding"];

/** Many of them have a name that is used only for a while, as in real projects. */
function sortFor(random: () => number, part: number): MadeSort {
  if (random() < 0.06) {
    const number = Math.floor(part * 180 + random() * 6);
    return { project: "a game", name: `test of part ${number}`, often: 0, minutes: 1 + (number % 9), processors: 2 + (number % 5), memoryGiB: 1 + (number % 4), fails: 0.1 };
  }
  let at = random() * sorts.reduce((all, { often }) => all + often, 0);
  return sorts.find(({ often }) => (at -= often) < 0) ?? sorts[0]!;
}

/** Runs that ended up to `now`, over as many days as it takes at about 70 a day. */
export function makeUpHistory(store: Store, runs: number, now: number): void {
  // Chance that comes out the same each time.
  let seed = 12;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  /** Around 1, and now and then far from it. */
  const about = (spread: number) => Math.exp(spread * (random() + random() + random() - 1.5) * 1.6);
  const days = Math.max(1, Math.round(runs / 70));
  const ends = Array.from({ length: runs }, () => {
    // Fewer at night and at the end of the week.
    for (;;) {
      const at = new Date(now - 2 * minute - random() * days * day);
      const isWeekend = at.getDay() % 6 === 0;
      const isNight = at.getHours() < 8;
      if (random() < (isWeekend ? 0.25 : 1) * (isNight ? 0.15 : 1)) return at.getTime();
    }
  }).sort((a, b) => a - b);
  const last = new Map<MadeSort, { ms: number; memoryGiB: number; processors: number }>();
  store.together(() => {
    ends.forEach((endedAt, i) => {
      const part = i / runs;
      const sort = sortFor(random, part);
      const growth = 1 + ((sort.grows ?? 1) - 1) * part;
      const luck = random();
      const state: RunState = luck < sort.fails ? "failed" : luck < sort.fails + 0.03 ? "stopped" : luck < sort.fails + 0.035 ? "lost" : "passed";
      const hasDoneAll = state === "passed" || random() < 0.5;
      const work = sort.work ? Math.round(20 + random() * 200) : null;
      const isIdle = sort.hold && random() < 0.3;
      const slept = random() < 0.002;
      const ms = (slept ? 7 * 60 * minute : 0) + (isIdle ? 1_500 : Math.max(2 * second, sort.minutes * minute * growth * about(0.35) * (work ? work / 100 : 1) * (hasDoneAll ? 1 : random())));
      const processors = sort.processors * about(0.2);
      const memoryGiB = sort.memoryGiB * growth * about(0.15);
      // Busy hours make others wait.
      const waitedMs = random() < 0.45 ? random() * 3 * second : about(1.2) * (sort.kind ? 14 : 5) * minute;
      const gaveUp = random() < 0.015;
      const known = last.get(sort);
      const expected = known
        ? { ms: known.ms * (work ? work / 100 : 1), processors: known.processors, memoryGiB: known.memoryGiB * 1.1 }
        : { ms: 10 * minute, processors: 4, memoryGiB: 6 };
      const startedAt = gaveUp ? null : Math.round(endedAt - ms);
      const { id } = store.add({
        id: null,
        key: `made up ${i}`,
        request: {
          project: sort.project,
          name: sort.name,
          command: ["bun", "run", sort.name],
          folder: `/home/somebody/${sort.project}`,
          branch: branches[Math.floor(random() * branches.length)]!,
          commit: Math.floor(random() * 2 ** 40).toString(16).padStart(10, "0").repeat(4),
          requester: requesters[Math.floor(random() ** 1.5 * requesters.length)]!,
          kind: sort.kind ?? "ordinary",
          work,
          hold: sort.hold ?? false,
        },
        process: { pid: 1, started: "long ago" },
        askedAt: Math.round((startedAt ?? endedAt) - waitedMs),
        startedAt,
        expected: { processors: expected.processors, memoryGiB: expected.memoryGiB, ms: expected.ms },
      });
      // The first ones are from before anything was measured.
      const isMeasured = part > 0.02 && !gaveUp;
      store.update(id, {
        state: gaveUp ? "stopped" : state,
        slept: slept && !gaveUp ? 1 : 0,
        endedAt,
        exitCode: gaveUp || state === "lost" ? null : { passed: 0, failed: 1, stopped: 143 }[state as "passed"],
        processorSeconds: isMeasured ? (isIdle ? 0.1 : (processors * ms) / 1_000) : null,
        peakMemoryGiB: isMeasured ? (isIdle ? 0.1 : memoryGiB) : null,
      });
      if (state === "passed" && !gaveUp && !isIdle && !slept && isMeasured) {
        const mixed = (old: number | undefined, next: number) => (old === undefined ? next : old * 0.8 + next * 0.2);
        last.set(sort, {
          ms: mixed(known?.ms, ms / (work ? work / 100 : 1)),
          processors: mixed(known?.processors, processors),
          memoryGiB: mixed(known?.memoryGiB, memoryGiB),
        });
      }
    });
  });
}

if (import.meta.main) {
  const [folder, count = "50000"] = process.argv.slice(2);
  const runs = Number(count);
  if (!folder || !Number.isSafeInteger(runs) || runs < 0) throw new Error("bun scripts/make-history.ts <folder> [runs]");
  const { Store } = await import("../src/service/database.ts");
  const { databaseFile, logsFolder, makeHome } = await import("../src/service/files.ts");
  const home = resolve(folder);
  if (existsSync(databaseFile(home))) throw new Error(`${databaseFile(home)} is there already, and may be somebody's. Give a new folder`);
  mkdirSync(home, { recursive: true });
  makeHome(home);
  const store = new Store(databaseFile(home));
  makeUpHistory(store, runs, Date.now());
  // As after two weeks: only the last ones still have their output.
  const lastId = store.lastId();
  for (let id = Math.max(1, lastId - 400); id <= lastId; id++) {
    writeFileSync(join(logsFolder(home), `${id}.log`), `$ the command of run ${id}\n${"a line of its output\n".repeat(20)}`);
  }
  store.close();
  console.log(`${runs} runs are in ${databaseFile(home)}`);
}
