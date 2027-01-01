// A runner killed in the moment between the start of its command and telling the watchdog which one it is. The pipe of
// the watchdog closes then without a group, and the watchdog becomes this program, which looks for the command.
// On macOS that moment is long: the command may run for many milliseconds before its parent hears of its id.

import { dlopen, ptr } from "bun:ffi";
import { readFileSync } from "node:fs";
import { environmentOf, ownProcesses } from "./leftovers.ts";

/** What the watchdog has to know of a command that is about to start. It says nothing of what is in `env`. */
export const trailTo = (env: Record<string, string | undefined>): string =>
  digest(Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${value}`])));

/** Ends the group of the command that the trail leads to, if it was started at all. */
function endUntold(trail: string): void {
  const us = lookAt(process.pid)!;
  // No system says for sure who started it: macOS writes down the one that took its place, if that was gone by then.
  // So all of this has to fit: it leads a group of its own, it has lost its parent as we have, it started after us, and
  // it has the very environment that the runner gave its command.
  const couldBe = (pid: number) => {
    const it = lookAt(pid);
    return it !== null && it.group === pid && it.parent === us.parent && it.started >= us.started;
  };
  for (let i = 0; i < 10; i++) {
    const environments = ownProcesses().filter(couldBe).map((pid) => ({ pid, environment: alone(environmentOf(pid)) }));
    for (const { pid, environment } of environments) if (digest(environment) === trail) end(pid);
    // One that is just becoming another program can't be read. Nobody else is waited for: it could be anybody's.
    if (environments.every(({ environment }) => environment.length > 0)) return;
    Bun.sleepSync(20);
  }
}

function end(group: number): void {
  try {
    process.kill(-group, "SIGKILL");
  } catch {
    // It has ended by itself.
  }
}

/** macOS has strings of its own after the environment, with empty ones between. */
const alone = (environment: string[]) => environment.slice(0, environment.indexOf(""));

/** Without what a shell changes when it becomes the program that it was told to start. */
const digest = (environment: string[]) =>
  new Bun.CryptoHasher("sha256")
    .update(environment.filter((each) => !/^(_|PWD|OLDPWD|SHLVL)=/.test(each)).sort().join("\0"))
    .digest("hex");

interface Seen {
  parent: number;
  group: number;
  /** Only to compare with another one. */
  started: number;
}

const lookAt = (pid: number): Seen | null => (process.platform === "darwin" ? lookOnMac(pid) : lookOnLinux(pid));

function lookOnLinux(pid: number): Seen | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "latin1");
    const words = stat.slice(stat.lastIndexOf(")") + 2).split(" ").map(Number);
    return { parent: words[1]!, group: words[2]!, started: words[19]! };
  } catch {
    return null;
  }
}

function lookOnMac(pid: number): Seen | null {
  const basicInfo = 3;
  const size = 136;
  const info = new DataView(new ArrayBuffer(size));
  mac ??= openMac();
  if (mac.proc_pidinfo(pid, basicInfo, 0, ptr(info), size) !== size) return null;
  const started = Number(info.getBigUint64(120, true)) * 1e6 + Number(info.getBigUint64(128, true));
  return { parent: info.getUint32(16, true), group: info.getUint32(100, true), started };
}

const openMac = () =>
  dlopen("libSystem.B.dylib", {
    proc_pidinfo: { args: ["i32", "i32", "u64", "ptr", "i32"], returns: "i32" },
  }).symbols;
let mac: ReturnType<typeof openMac> | undefined;

if (import.meta.main) endUntold(process.argv[2]!);
