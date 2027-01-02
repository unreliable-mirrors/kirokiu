// What a run starts has a lower priority than ordinary programs, so that the system itself gives way to the person. It
// has to be so from the command's first moment, or what the command starts at once would get away from it. So nobody
// changes it afterwards: on Windows the command is born with it, and elsewhere `nice` gets it and becomes the command.

import { closeSync, openSync, readSync, writeFileSync } from "node:fs";
import { constants, getPriority, setPriority } from "node:os";
import { isUtilityAtMost } from "./posix.ts";
import type { Program } from "./program.ts";
import { kernel32 } from "./windows.ts";

/** As numbers of `nice`. Windows has only classes, and for it this one means "below normal". */
const { PRIORITY_NORMAL: ordinary, PRIORITY_BELOW_NORMAL: lower } = constants.priority;

/** How far below ordinary programs a process is. Not above 0 if it isn't, and null if the system doesn't say. */
export function priorityOf(pid: number): number | null {
  try {
    return getPriority(pid);
  } catch {
    return null;
  }
}

/** Back to that of ordinary programs, if this process has a lower one. macOS and Linux don't let a user do that. */
export function beOrdinary(): void {
  if ((priorityOf(process.pid) ?? ordinary) > ordinary) trySet(ordinary);
}

/**
 * On Windows: what `start` starts gets the lower priority of this process, which has it only for that moment. The job
 * could impose one too, but on this process as well, and then no program could choose an even lower one for itself.
 *
 * On a full computer a lower one may have to wait for seconds, and that would hit this process in the middle of it. So
 * this thread is raised within its process meanwhile, which comes to just the ordinary priority. Nobody inherits that.
 */
export function atLowerPriority<Result>(start: () => Result): Result {
  const own = priorityOf(process.pid);
  if (own === null || own >= lower) return start();
  const { GetCurrentThread, GetThreadPriority, SetThreadPriority } = kernel32();
  const thread = GetCurrentThread();
  const ownInProcess = GetThreadPriority(thread);
  const highest = 2;
  SetThreadPriority(thread, highest);
  const isLower = trySet(lower);
  try {
    return start();
  } finally {
    if (isLower) trySet(own);
    SetThreadPriority(thread, ownInProcess);
  }
}

function trySet(priority: number): boolean {
  try {
    setPriority(priority);
    return true;
  } catch {
    return false;
  }
}

/** Never one from PATH, which may be anybody's. The last folder is that of NixOS. */
const systemFolders = "/usr/bin:/bin:/usr/sbin:/run/current-system/sw/bin";

/**
 * On macOS and Linux, where this process couldn't get its own priority back: the words that start the program through
 * `nice`. It keeps the process id and the environment. Null if there is no `nice`, or nothing to lower.
 *
 * macOS writes the number of `nice` down, and its scheduler doesn't heed it, not even 19. What counts there is the
 * sort of work, and `taskpolicy` allows all in the run at most "utility": below ordinary programs, and above "background",
 * which hardly gets anything beside others. It would also lift one that is in the background already, so not then. The
 * number is still set, as it is what anybody can see and ask for.
 */
export function throughNice({ path, words: [name = "", ...args] }: Program, PATH = ""): string[] | null {
  const own = priorityOf(process.pid);
  const clamp = process.platform === "darwin" && !isUtilityAtMost() ? Bun.which("taskpolicy", { PATH: systemFolders }) : null;
  if (own === null || (own >= lower && !clamp)) return null;
  const nice = Bun.which("nice", { PATH: systemFolders });
  if (!nice) return null;
  const before = [...(clamp ? [clamp, "-c", "utility"] : []), nice, "-n", String(Math.max(0, lower - own)), "--"];
  // Not every `nice` knows what to do with these.
  if (isForSh(path)) return [...before, "/bin/sh", path, ...args];
  // By its name, as that is what the program gets to see. An empty folder in PATH means the working folder, where
  // `findProgram` never looks.
  const isFoundAgain = name.includes("/") || !PATH.split(":").includes("");
  return [...before, isFoundAgain ? name : path, ...args];
}

/** A script without a first line that says who reads it: then sh does, as everywhere. All others have a zero byte early on. */
function isForSh(path: string): boolean {
  const start = Buffer.alloc(128);
  try {
    const file = openSync(path, "r");
    try {
      const text = start.subarray(0, readSync(file, start));
      return !text.includes(0) && text.toString("latin1", 0, 2) !== "#!";
    } finally {
      closeSync(file);
    }
  } catch {
    // It may be started, but not read.
    return false;
  }
}

/**
 * Most Linux systems first divide the processors among the sessions, and `nice` counts only within one. The command has
 * a session of its own, so the whole session is lowered too.
 */
export function lowerSession(command: { readonly pid: number; readonly exitCode: number | null }, attempts = 10): void {
  if (process.platform !== "linux" || command.exitCode !== null) return;
  try {
    writeFileSync(`/proc/${command.pid}/autogroup`, String(lower));
  } catch (error) {
    // Linux takes only one such change every 100 ms, from all programs together. Anything else stays as it is.
    if ((error as NodeJS.ErrnoException).code !== "EAGAIN" || attempts <= 1) return;
    setTimeout(() => lowerSession(command, attempts - 1), 110 + Math.random() * 50).unref();
  }
}
