// Temporary: breaks the important rules one at a time, and looks whether the test of each one fails.
import { readFileSync, writeFileSync } from "node:fs";
const win = process.platform === "win32";
type M = [rule: string, file: string, from: string, to: string, tests: string, pattern: string, on?: "win" | "posix"];
const R = "test/runner/run.test.ts", E = "test/runner/ending.test.ts";
const all: M[] = [
  ["job ends all", "src/platform/tree-windows.ts", "const endsAll = 0x2000;", "const endsAll = 0;", E, "after a forced kill, and", "win"],
  ["others ended before the end", "src/platform/tree-windows.ts", "while (this.#endOthers() > 0 &&", "while (false &&", E, "before the next one", "win"],
  ["exact code", "src/platform/tree-windows.ts", "return isRead ? exact[0]! : rough;", "return rough;", R, "exactly", "win"],
  ["exact exit", "src/platform/exit.ts", "code > 255", "false", R, "exactly", "win"],
  ["cmd quoting", "src/platform/program.ts", '.replace(/%/g, "%%cd:~,%")', "", R, "a .cmd file", "win"],
  ["shim", "src/runner/run.ts", "whenShimEnds(() => exitWith(exitCodes.failed));", "", "test/installed.test.ts", "by force", "win"],
  ["watchdog", "src/platform/tree-posix.ts", 'kill -9 "-$0"', "exit", E, "as on CI", "posix"],
  ["watchdog has its own session", "src/platform/tree-posix.ts", '      detached: true,\n    }).unref();', "    }).unref();", E, "whole group is killed", "posix"],
  ["watchdog is told", "src/platform/tree-posix.ts", 'writeSync(this.#leash, "\\n");', "return;", E, "watchdog is gone", "posix"],
  ["SIGKILL after 2 s", "src/platform/tree-posix.ts", 'if (lives) signal(this.#group, "SIGKILL");', "", E, "ends its own group", "posix"],
  ["the mark at the end", "src/platform/tree-posix.ts", "if (this.#mark) endLeftovers(this.#mark.run, this.#mark.home);", "", E, "left some behind", "posix"],
  ["not the mark when nested", "src/runner/run.ts", "makeTree(null)", 'makeTree({ run: Number(process.env.KIROKIU_RUN), home: kirokiuHome() })', E, "ends its own group", "posix"],
  ["nohup", "src/runner/stop.ts", "if (!onWindows && isIgnored(number)) continue;", "", E, "nohup", "posix"],
  ["real pipes", "src/platform/tree-posix.ts", "stdout: out?.writeEnd ??", 'stdout: out ? "pipe" :', R, "again by name", "posix"],
  ["one pipe", "src/platform/tree-posix.ts", "out && !oursGoToOnePlace() ?", "out ?", R, "again by name", "posix"],
  ["escaped output", "src/runner/output.ts", "Date.now() - this.#changedAt > silenceMs", "false", R, "got away", "posix"],
  ["stopped while waiting", "src/runner/run.ts", "stop.asked.then(() => null)", "new Promise<null>(() => {})", E, "while it waits: its place"],
  ["stopped is stopped", "src/runner/run.ts", 'isStopped ? "stopped" :', "", E, "and it is stopped"],
  ["nested at once", "src/runner/run.ts", "return Boolean(KIROKIU_RUN) ||", "return", R, "with KIROKIU_RUN or CI"],
  ["CI at once", "src/runner/run.ts", '!["", "0", "false"]', '!["", "0", "false", "true"]', R, "with KIROKIU_RUN or CI"],
  ["back-pressure", "src/runner/output.ts", "const isOut = await writeAll(file, chunk);", "const isOut = true; void writeAll(file, chunk.slice());", R, "slow reader"],
  ["reader gone", "src/runner/output.ts", "if (!isOut) return;", "", R, "nobody reads"],
  ["log trouble", "src/runner/log.ts", "this.onTrouble((error as Error).message);", "throw error;", R, "told once"],
  ["log cut", "src/runner/log.ts", "chunk.subarray(0, this.#left)", "chunk", R, "much output"],
  ["place once", "src/runner/waiting.ts", "if (isBeginning ? said !== null : said === place) return;", "", "test/runner/parts.test.ts", "come again only"],
];
let bad = 0;
for (const [rule, file, from, to, tests, pattern, on] of all) {
  if (on && (on === "win") !== win) continue;
  const was = readFileSync(file, "utf8");
  if (!was.includes(from)) { console.log(`NOT THERE ${rule}`); bad++; continue; }
  writeFileSync(file, was.replace(from, () => to));
  const run = Bun.spawnSync([process.execPath, "test", "--timeout=25000", tests, "-t", pattern], { timeout: 75_000 });
  writeFileSync(file, was);
  const failed = /\(fail\)/.test(run.stderr.toString());
  if (!failed) bad++;
  console.log(`${failed ? "red, as it should" : "STILL GREEN"}: ${rule}`);
}
process.exit(bad ? 1 : 0);
