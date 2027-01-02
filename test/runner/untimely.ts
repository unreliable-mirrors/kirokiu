// Comes before the first line of a runner, as `--preload`, and lets something happen to it in the moment when it starts
// its command. Only for a run with the name `x`: what the runner starts gets the same environment.
// UNTIMELY is `killed <children...>`: once these are there, and before the watchdog is told of the command. With
// `alone` in front, no watchdog was ever there. Or `refused` and `failed`: no watchdog can be started, and the
// file `started` in the home folder says if the command was, as it may be ended too soon to say so itself.
// With `no-nice` the computer has no `nice`.

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childrenFolder } from "./children.ts";

const words = (process.env.UNTIMELY ?? "").split(" ");
const isAlone = words[0] === "alone";
const [what, ...children] = isAlone ? words.slice(1) : words;

if (process.argv[2] === "run" && process.argv[3] === "x") {
  const { spawn, spawnSync } = Bun;
  const all = Bun as { spawn: unknown; spawnSync: unknown; which: unknown };
  if (what === "no-nice") all.which = () => null;
  all.spawnSync = (...order: Parameters<typeof spawnSync>) => {
    if (what === "refused") throw new Error("There is no room for one more process");
    if (what === "failed") return { success: false };
    return isAlone ? { success: true } : spawnSync(...order);
  };
  all.spawn = (...order: Parameters<typeof spawn>) => {
    const command = spawn(...order);
    if (what === "refused" || what === "failed") writeFileSync(join(process.env.KIROKIU_HOME!, "started"), "");
    // The service is started like this too, but not by a run that has its turn.
    if (what !== "killed" || !order.flat().includes("command")) return command;
    const folder = childrenFolder(process.env.KIROKIU_HOME!);
    while (!children.every((name) => existsSync(join(folder, name)))) Bun.sleepSync(5);
    process.kill(process.pid, "SIGKILL");
    return command;
  };
}
