// Ends a process that this one didn't start, which is only known by what a file says of it. So it has to be proven
// first that it is the right one, and whatever can't be read proves nothing.

import { readFileSync } from "node:fs";
import { commandLineOf } from "./caller.ts";
import { wordsOnMac } from "./leftovers.ts";
import { startOf, type ProcessId } from "./process.ts";
import { kernel32 } from "./windows.ts";

/**
 * Ends it by force if it started at that moment, and if `isRight` says so of the words of its command. Returns whether
 * it did. It may still be there for a moment.
 */
export function endIfRight({ pid, started }: ProcessId, isRight: (words: string[]) => boolean): boolean {
  // `startOf` and not `lives`, which takes what it can't read for alive.
  const isIt = () => startOf(pid) === started && isRight(wordsOf(pid));
  try {
    if (process.platform === "win32") return endOnWindows(pid, isIt);
    // Nothing comes between the look and the end, and these systems give an id again only after all others.
    if (!isIt()) return false;
    process.kill(pid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/** While somebody has a handle on a process, Windows gives its id to no other. So it is opened before the look. */
function endOnWindows(pid: number, isIt: () => boolean): boolean {
  const [terminate, queryLimited] = [0x1, 0x1000];
  const handle = kernel32().OpenProcess(terminate | queryLimited, 0, pid);
  if (!handle) return false;
  try {
    return isIt() && kernel32().TerminateProcess(handle, 1) !== 0;
  } finally {
    kernel32().CloseHandle(handle);
  }
}

/** The program and its arguments. Empty if they can't be read. */
export function wordsOf(pid: number): string[] {
  if (process.platform === "win32") return splitLine(commandLineOf(pid) ?? "");
  if (process.platform === "darwin") return wordsOnMac(pid).command;
  return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").slice(0, -1);
}

/**
 * Takes a line apart that `commandLine` made. It puts every word in quotes, so a line in which one
 * has none isn't ours, and gives nothing.
 */
export function splitLine(line: string): string[] {
  const words: string[] = [];
  const next = /"((?:[^"\\]|\\+(?=[^"\\])|(?:\\\\)+(?=")|(?:\\\\)*\\")*)"(?: |$)/y;
  while (next.lastIndex < line.length) {
    const [, quoted] = next.exec(line) ?? [];
    if (quoted === undefined) return [];
    const half = (backslashes: string) => backslashes.slice(backslashes.length / 2);
    words.push(quoted.replace(/(\\*)\\"/g, (_, before: string) => `${half(before)}"`).replace(/\\+$/, half));
  }
  return words;
}
