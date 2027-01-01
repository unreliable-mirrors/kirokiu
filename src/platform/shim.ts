// On Windows the installed `kirokiu` is a small program, kirokiu.exe, that starts Bun and waits for it. It is the one
// that the caller knows, and so the one that a tool ends by force: this process would go on, and its command too.

import { ptr } from "bun:ffi";
import { basename } from "node:path";
import { lives, startOf, thisProcess } from "./process.ts";
import { kernel32 } from "./windows.ts";

const lookEveryMs = 200;

/** Only an installed one has a kirokiu.exe. A copy of the repo is called through Bun. */
const isInstalled = /[\\/]node_modules[\\/]/.test(import.meta.path);

/** Calls `then` once kirokiu.exe is gone, if it is what started this process. */
export function whenShimEnds(then: () => void): void {
  if (process.platform !== "win32") return;
  const pid = process.ppid;
  const started = startOf(pid);
  // It was ended while Bun was still starting, and its id may belong to somebody else by now.
  if (started === null || BigInt(started) > BigInt(thisProcess().started)) {
    if (isInstalled) then();
    return;
  }
  if (nameOf(pid) !== "kirokiu.exe") return;
  const timer = setInterval(() => {
    if (lives({ pid, started })) return;
    clearInterval(timer);
    then();
  }, lookEveryMs);
  timer.unref();
}

/** The name of its program, in small letters. Null if it can't be read. Only on Windows. */
export function nameOf(pid: number): string | null {
  const { OpenProcess, QueryFullProcessImageNameW, CloseHandle } = kernel32();
  const queryLimited = 0x1000;
  const handle = OpenProcess(queryLimited, 0, pid);
  if (!handle) return null;
  const path = new Uint16Array(32 * 1024);
  const length = new Uint32Array([path.length]);
  const isRead = QueryFullProcessImageNameW(handle, 0, ptr(path), ptr(length));
  CloseHandle(handle);
  return isRead ? basename(Buffer.from(path.buffer, 0, 2 * length[0]!).toString("utf16le")).toLowerCase() : null;
}
