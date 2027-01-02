// On macOS and Linux the command gets a session and a process group of its own, which the runner ends by signals. If
// the runner is killed by force, a small watchdog does it. What left the group is found by its mark.

import { closeSync, existsSync, fstatSync, writeSync } from "node:fs";
import { join } from "node:path";
import { exitCodes, KirokiuError } from "../errors.ts";
import { aloneFlags } from "./detached.ts";
import { endLeftovers } from "./leftovers.ts";
import { makePipe } from "./posix.ts";
import { lowerSession, throughNice } from "./priority.ts";
import { ProcessMeter } from "./process-meter.ts";
import { refused, type Program } from "./program.ts";
import { graceMs, type Chunks, type Start, type Started, type Tree } from "./tree.ts";
import { trailTo } from "./untold.ts";
import type { TreeUse } from "./tree-use.ts";

/** The run whose KIROKIU_RUN and KIROKIU_HOME the command gets, if nobody else has them. */
export interface Mark {
  run: number;
  home: string;
}

export class TreeOnPosix implements Tree {
  readonly #mark: Mark | null;
  #group: number | null = null;
  /** Made when somebody asks first: nothing may come between the start of the command and telling the watchdog. */
  #meter: ProcessMeter | null = null;
  #endedSeconds: () => number | null = () => null;
  /** The end of the watchdog's pipe that closes with this process. */
  #leash: number | null = null;

  constructor(mark: Mark | null) {
    this.#mark = mark;
  }

  start({ program, env, output }: Start): Started {
    const leash = startWatchdog(env);
    let started;
    try {
      started = startCommand({ program, env, output });
    } catch (reason) {
      release(leash);
      throw reason;
    }
    const { command, out, error } = started;
    try {
      // If this process is killed before, the watchdog has to look for the command.
      writeSync(leash, `${command.pid}\n`);
    } catch {
      // Somebody has ended the watchdog.
      signal(command.pid, "SIGKILL");
      closeSync(leash);
      throw noWatchdog();
    }
    lowerSession(command);
    this.#group = command.pid;
    this.#leash = leash;
    this.#endedSeconds = () => {
      const used = command.resourceUsage()?.cpuTime.total;
      return used === undefined ? null : Number(used) / 1e6;
    };
    return {
      pid: command.pid,
      exitCode: command.exited,
      output: out && read(out.readEnd),
      error: error && error !== out ? read(error.readEnd) : null,
    };
  }

  async end(): Promise<void> {
    if (this.#group === null) return;
    try {
      // What is left takes its time with it.
      this.#meter?.look();
    } catch {
      // Ending it matters more.
    }
    const giveUpAt = Date.now() + graceMs;
    let lives = signal(this.#group, "SIGTERM");
    while (lives && Date.now() < giveUpAt) {
      await Bun.sleep(5);
      lives = signal(this.#group, 0);
    }
    if (lives) {
      signal(this.#group, "SIGKILL");
      // It takes them a moment to be gone. Where nobody buries orphans, as in some containers, they never are.
      const killedAt = Date.now();
      while (signal(this.#group, 0) && Date.now() < killedAt + 500) await Bun.sleep(5);
    }
    if (this.#mark) endLeftovers(this.#mark.run, this.#mark.home);
    // From here on the number may belong to another group.
    this.#group = null;
    this.#meter?.close();
    if (this.#leash !== null) release(this.#leash);
    this.#leash = null;
  }

  use(): TreeUse {
    if (!this.#meter) {
      const group = this.#group ?? 0;
      this.#meter = new ProcessMeter({ pid: group, group, mark: this.#mark, endedSeconds: this.#endedSeconds });
      if (this.#group === null) this.#meter.close();
    }
    return this.#meter.look();
  }

  /** Nothing is in the way here: the service is started in a session of its own. */
  aroundStart(start: () => Promise<void>): Promise<void> {
    return start();
  }
}

function startCommand({ program, env, output }: Start) {
  const reads = output === "read";
  const out = reads ? makePipe() : null;
  // With `2>&1` one pipe for both, as without kirokiu: two would mix up their order.
  const error = out && !oursGoToOnePlace() ? makePipe() : out;
  try {
    const command = spawn(program, {
      env,
      stdin: "inherit",
      stdout: out?.writeEnd ?? "inherit",
      stderr: error?.writeEnd ?? "inherit",
      detached: true,
    });
    return { command, out, error };
  } catch (reason) {
    for (const pipe of new Set([out, error])) if (pipe) closeSync(pipe.readEnd);
    throw refused(program, reason);
  } finally {
    // The command has its own by now. The output is over once nobody has one any more.
    for (const pipe of new Set([out, error])) if (pipe) closeSync(pipe.writeEnd);
  }
}

type Options = Omit<Bun.Spawn.SpawnOptions<"inherit", number | "inherit", number | "inherit">, "argv0">;

function spawn(program: Program, options: Options) {
  const lowered = throughNice(program, options.env?.PATH);
  if (lowered) return Bun.spawn(lowered, options);
  const { path, words } = program;
  try {
    return Bun.spawn(words, { ...options, argv0: path });
  } catch (error) {
    // A script without a first line that says who reads it: then sh does, as everywhere.
    if ((error as NodeJS.ErrnoException).code !== "ENOEXEC") throw error;
    return Bun.spawn(["/bin/sh", path, ...words.slice(1)], options);
  }
}

/** To the whole group. False if nobody is in it any more. */
function signal(group: number, which: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-group, which);
  } catch {
    return false;
  }
}

/**
 * Reads the group from its input, waits for one more line, and ends the group by force if the input closes before. If
 * it closes without a group, this process was killed in the middle of starting the command, and `untold.ts` looks for
 * it. The command must have no end of this pipe: Linux closes it by itself, and on macOS `Bun.spawn` does.
 *
 * It is ready before there is a command: with `&` it has no parent, which is so once `spawnSync` returns, and with a
 * session of its own it also outlives somebody who ends our whole group. Its environment is empty: no mark leads to
 * it. Our id is only there for who looks at the list of processes.
 */
function startWatchdog(env: Start["env"]): number {
  const script = 'exec 3<&0; (read group <&3 || exec "$@"; read x <&3 && exit; kill -9 "-$group") &';
  // On macOS sh is a program that starts bash, and takes twice as long.
  const shell = existsSync("/bin/dash") ? "/bin/dash" : "/bin/sh";
  const look = [process.execPath, ...aloneFlags, untold, trailTo(env)];
  const { readEnd, writeEnd } = makePipe();
  let isThere = false;
  try {
    isThere = Bun.spawnSync([shell, "-c", script, String(process.pid), ...look], {
      env: {},
      // No folder that somebody wants to delete, and no settings for Bun from there.
      cwd: "/",
      stdin: readEnd,
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
    }).success;
  } catch {
    // There is no sh, or no room for one more process.
  }
  closeSync(readEnd);
  if (isThere) return writeEnd;
  closeSync(writeEnd);
  throw noWatchdog();
}

/** The watchdog ends. Two lines, as it may not have a group yet. */
function release(leash: number): void {
  try {
    writeSync(leash, "\n\n");
  } catch {
    // Somebody has ended it.
  }
  closeSync(leash);
}

const untold = join(import.meta.dir, "untold.ts");

const noWatchdog = () =>
  new KirokiuError("No watchdog could be started, and without it the command could go on after kirokiu. So it doesn't run.", exitCodes.system);

async function* read(readEnd: number): Chunks {
  try {
    yield* Bun.file(readEnd).stream();
  } finally {
    closeSync(readEnd);
  }
}

function oursGoToOnePlace(): boolean {
  try {
    const [output, error] = [fstatSync(1), fstatSync(2)];
    return output.dev === error.dev && output.ino === error.ino;
  } catch {
    // One of them is closed.
    return false;
  }
}
