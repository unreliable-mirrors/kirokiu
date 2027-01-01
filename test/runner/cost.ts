// What looking costs: starts a command of three processes with this much memory, looks at it many times, and prints the
// processor time of one look in ms: `bun cost.ts [MiB]`. In a process of its own, as on Windows it enters a job.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { exitWith } from "../../src/platform/exit.ts";
import { makeTree } from "../../src/platform/make-tree.ts";
import { findProgram } from "../../src/platform/program.ts";

const mebibytes = Number(process.argv[2] ?? 100);
const tree = makeTree({ run: 1, home: tmpdir() });
const words = [process.execPath, join(import.meta.dir, "use.ts"), String(mebibytes), "0", "15000", "2"];
const env = { ...process.env, KIROKIU_RUN: "1", KIROKIU_HOME: tmpdir() };
tree.start({ program: findProgram(words), env, output: "pass" });
while (tree.use().memoryGiB < mebibytes / 1024) await Bun.sleep(100);
const before = process.cpuUsage();
const looks = process.platform === "win32" ? 5_000 : 100;
let most = 0;
for (let i = 0; i < looks; i++) most = Math.max(most, tree.use().memoryGiB);
const { user, system } = process.cpuUsage(before);
console.log(JSON.stringify({ ms: (user + system) / 1000 / looks, memoryGiB: most }));
await tree.end(false);
exitWith(0);
