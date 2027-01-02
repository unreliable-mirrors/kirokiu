// How long an agent waits for the hook before each shell command: `bun scripts/hook-speed.ts [times]`. It is called as
// Claude Code calls it, directly and without a shell. On a busy computer only the processor time says something.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeCopy, hookName, rulesName } from "../src/setup/copies.ts";
import { hookHandler } from "../src/setup/hook-entry.ts";

const times = Number(process.argv[2] ?? 30);
const folder = mkdtempSync(join(tmpdir(), "kirokiu-speed-"));
try {
  const repo = join(folder, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "kirokiu.json"), '{ "heavy": ["bun run test:slow", "bun test"] }');
  writeFileSync(join(folder, "empty.ts"), "");
  for (const name of [hookName, rulesName] as const) writeCopy(folder, name);
  const { command, args } = hookHandler(folder);
  const input = (text: string, cwd: string) => JSON.stringify({ tool_name: "Bash", tool_input: { command: text }, cwd });
  const cases: [string, string[], string][] = [
    ["Bun alone, with an empty script", ["--no-env-file", join(folder, "empty.ts")], ""],
    ["no kirokiu.json", args, input("git status && ls -la", folder)],
    ["a light command beside one", args, input("git status && ls -la", repo)],
    ["a heavy one, which is stopped", args, input("cd . && bun run test:slow", repo)],
    ["a session that gets the rules", args, JSON.stringify({ hook_event_name: "SessionStart", cwd: repo })],
  ];
  const measured = cases.map(() => ({ wall: [] as number[], processor: [] as number[] }));
  const env = { ...process.env, CI: undefined, KIROKIU_RUN: undefined };
  // By turns, so that what else the computer does meets them all.
  for (let time = -2; time < times; time++) {
    for (const [i, [, words, stdin]] of cases.entries()) {
      const began = performance.now();
      const { resourceUsage } = Bun.spawnSync([command, ...words], { stdin: Buffer.from(stdin), env, windowsHide: true });
      if (time < 0) continue;
      measured[i]!.wall.push(performance.now() - began);
      measured[i]!.processor.push(Number(resourceUsage.cpuTime.total) / 1000);
    }
  }
  for (const [i, [name]] of cases.entries()) {
    const at = (list: number[], part: number) => list.sort((a, b) => a - b)[Math.floor(part * (list.length - 1))]!.toFixed(0);
    const { wall, processor } = measured[i]!;
    console.log(`${name}: ${at(wall, 0.5)} ms (best ${at(wall, 0)}, 9 of 10 below ${at(wall, 0.9)}), processor ${at(processor, 0.5)} ms`);
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
