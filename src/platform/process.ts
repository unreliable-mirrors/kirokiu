// Whether a process still lives. Systems give old ids to new programs, so an id alone says nothing: the moment when
// the process started goes with it. How it is read on each system: ADR 0006.

import { dlopen, ptr } from "bun:ffi";
import { readFileSync } from "node:fs";
import { kernel32 } from "./windows.ts";

export interface ProcessId {
  pid: number;
  /** Only to compare with another one of the same computer: each system writes it in its own way. */
  started: string;
}

/** When the process started, or null if there is none, or it has ended. */
export function startOf(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === "win32") return startOnWindows(pid);
  return process.platform === "darwin" ? startOnMac(pid) : startOnLinux(pid);
}

export function lives({ pid, started }: ProcessId): boolean {
  try {
    return startOf(pid) === started;
  } catch {
    // It couldn't be read. Taking a turn away from a run that goes on would be worse than keeping it a little longer.
    return true;
  }
}

/** Whether no process has this id, for when nobody knows when it started. One that can't be asked counts as there. */
export function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export function thisProcess(): ProcessId {
  const started = startOf(process.pid);
  if (started === null) throw new Error("Can't read when this process started");
  return { pid: process.pid, started };
}

function startOnWindows(pid: number): string | null {
  const queryLimited = 0x1000;
  const stillActive = 259;
  const handle = kernel32().OpenProcess(queryLimited, 0, pid);
  if (!handle) return null;
  try {
    const times = new BigUint64Array(4);
    const exitCode = new Uint32Array(1);
    if (!kernel32().GetProcessTimes(handle, ptr(times), ptr(times, 8), ptr(times, 16), ptr(times, 24))) return null;
    // Windows keeps an ended process for as long as somebody has a handle on it.
    if (!kernel32().GetExitCodeProcess(handle, ptr(exitCode)) || exitCode[0] !== stillActive) return null;
    return String(times[0]);
  } finally {
    kernel32().CloseHandle(handle);
  }
}

const openMac = () =>
  dlopen("libSystem.B.dylib", {
    proc_pidinfo: { args: ["i32", "i32", "u64", "ptr", "i32"], returns: "i32" },
  }).symbols;
let mac: ReturnType<typeof openMac> | undefined;

function startOnMac(pid: number): string | null {
  const basicInfo = 3;
  const size = 136;
  const zombie = 5;
  const info = new DataView(new ArrayBuffer(size));
  mac ??= openMac();
  if (mac.proc_pidinfo(pid, basicInfo, 0, ptr(info), size) !== size) return null;
  if (info.getUint32(4, true) === zombie) return null;
  return `${info.getBigUint64(120, true)}.${String(info.getBigUint64(128, true)).padStart(6, "0")}`;
}

function startOnLinux(pid: number): string | null {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "latin1");
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
  // The name comes before, in brackets, and may hold anything.
  const words = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  if (words[0] === "Z" || words[0] === "X") return null;
  // Counted from the start of the computer, so that start goes with it.
  return `${readFileSync("/proc/sys/kernel/random/boot_id", "latin1").trim()}:${words[19]}`;
}
