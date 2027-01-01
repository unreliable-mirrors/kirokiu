// How long the history takes, and for how long at most nobody gets a turn meanwhile: `bun scripts/history-speed.ts [runs]`.
// It asks as the service does for a page, in a database of its own.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dayBefore, History } from "../src/service/history.ts";
import { Store } from "../src/service/database.ts";
import { makeUpHistory } from "./make-history.ts";

const runs = Number(process.argv[2] ?? 50_000);
const times = 10;
const folder = mkdtempSync(join(tmpdir(), "kirokiu-history-"));
try {
  const path = join(folder, "kirokiu.db");
  const store = new Store(path);
  makeUpHistory(store, runs, Date.now());
  const busiest = { project: "a game", name: "test" };
  const questions = {
    "the last 30 days": { days: 30, project: null, requester: null, sort: null },
    "everything": { days: null, project: null, requester: null, sort: null },
    "one sort, ever": { days: null, project: null, requester: null, sort: busiest },
  };

  console.log(`${runs} runs, since ${new Date(dayBefore(Date.now(), Math.round(runs / 70))).toLocaleDateString("sv")}. Each ${times} times, in ms:`);
  for (const [what, question] of Object.entries(questions)) {
    const took: number[] = [];
    let longest = 0;
    for (let time = 0; time < times; time++) {
      let began = performance.now();
      const first = began;
      // What goes on without a pause is between two of these.
      const rest = async () => {
        longest = Math.max(longest, performance.now() - began);
        await new Promise<void>((resolve) => setImmediate(resolve));
        began = performance.now();
      };
      // A new one each time, as after a start of the service.
      const answer = await new History({ store, now: Date.now, hasLog: () => true, rest }).look(question, () => true);
      JSON.stringify(answer);
      longest = Math.max(longest, performance.now() - began);
      took.push(performance.now() - first);
    }
    took.sort((a, b) => a - b);
    console.log(`  ${what.padEnd(18)} ${took[times >> 1]!.toFixed(0).padStart(4)} usually, ${took.at(-1)!.toFixed(0)} at most; the longest without a pause was ${longest.toFixed(1)}`);
  }
  store.close();
} finally {
  rmSync(folder, { recursive: true, force: true });
}
