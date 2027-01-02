// Which program called `kirokiu`: the one that `hold` keeps the turn for, and whose tree it measures.
//
// On macOS and Linux it is the parent: the installed kirokiu becomes Bun without a new process, and so does
// `sh -c "kirokiu ..."`. On Windows others are in between. Seen with Bun 1.5, Node 26, npm and Git for Windows:
//
//     spawn("kirokiu")                     caller > kirokiu.exe > bun
//     spawn with a shell, a script of npm  caller > cmd /d /s /c "kirokiu ..." > kirokiu.exe > bun
//     a script read by Git's sh            sh > its copy, which only waits > kirokiu.exe > bun
//
// All of these are passed over. A shell that does anything else is a caller like any other.

import { ptr } from "bun:ffi";
import { basename } from "node:path";
import { startOf, type ProcessId } from "./process.ts";
import { nameOf } from "./shim.ts";
import { kernel32, ntdll } from "./windows.ts";

/** Null if it is gone already, so that nobody can tell. */
export function findCaller(): ProcessId | null {
  if (process.platform !== "win32") {
    // 1 takes care of those whose parent is gone.
    return process.ppid > 1 ? identify(process.ppid) : null;
  }
  let at = parentOf(process.pid);
  if (at && nameOf(at.pid) === "kirokiu.exe") at = parentOf(at.pid);
  while (at) {
    const line = commandLineOf(at.pid);
    const above: ProcessId | null = line === null ? null : parentOf(at.pid);
    if (!above || !(onlyCallsKirokiu(line!) || isCopy(at.pid, line!, above.pid))) break;
    at = above;
  }
  return at;
}

export function identify(pid: number): ProcessId | null {
  const started = startOf(pid);
  return started === null ? null : { pid, started };
}

const shells = /^(cmd|sh|bash|dash|zsh)(\.exe)?$/i;

/** `cmd /d /s /c "kirokiu hold x"`, and nothing before or after it. */
export function onlyCallsKirokiu(line: string): boolean {
  const [, quoted, plain, rest = ""] = line.match(/^(?:"([^"]*)"|(\S+))\s+(.*)$/s) ?? [];
  if (!shells.test(basename((quoted ?? plain ?? "").replaceAll("\\", "/")))) return false;
  return /^(?:[/-][a-z:]+\s+)*?[/-]l?c\s+["']*(?:[^"'&|;<>\n]*[\\/])?kirokiu(?:\.exe)?["']?\s[^&|;\n]*$/is.test(rest);
}

/** Git's sh makes a copy of itself for each program that it starts. */
function isCopy(pid: number, line: string, parent: number): boolean {
  const name = nameOf(pid);
  return name !== null && shells.test(name) && nameOf(parent) === name && commandLineOf(parent) === line;
}

/** Windows keeps the id of a parent that is gone, and may have given it to somebody else since. */
function parentOf(pid: number): ProcessId | null {
  const info = new DataView(new ArrayBuffer(48));
  const basicInformation = 0;
  if (!query(pid, (handle) => ntdll().NtQueryInformationProcess(handle, basicInformation, ptr(info), 48, null) === 0)) return null;
  const parent = identify(Number(info.getBigUint64(40, true)));
  const own = startOf(pid);
  return parent && own && BigInt(parent.started) <= BigInt(own) ? parent : null;
}

/** As it was given to Windows, in one piece. Null if it can't be read. */
export function commandLineOf(pid: number): string | null {
  const commandLineInformation = 60;
  // The longest line that Windows takes, after its length and where it is.
  const info = new DataView(new ArrayBuffer(16 + 2 * 32_768));
  const isRead = query(
    pid,
    (handle) => ntdll().NtQueryInformationProcess(handle, commandLineInformation, ptr(info), info.byteLength, null) === 0,
  );
  return isRead ? Buffer.from(info.buffer, 16, info.getUint16(0, true)).toString("utf16le") : null;
}

function query(pid: number, ask: (handle: bigint) => boolean): boolean {
  const queryLimited = 0x1000;
  const handle = kernel32().OpenProcess(queryLimited, 0, pid);
  if (!handle) return false;
  try {
    return ask(handle);
  } finally {
    kernel32().CloseHandle(handle);
  }
}
