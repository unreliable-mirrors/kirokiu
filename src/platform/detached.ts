// Starts a program that outlives whoever started it, in two steps: this process starts `detached-step.ts`, which
// starts the program and ends at once. Then no parent id leads from the program to its caller, and nothing that ends
// the caller's tree finds it. Why it takes two steps, and the jobs of Windows: ADR 0006.

import { ptr } from "bun:ffi";
import { join } from "node:path";
import { kernel32 } from "./windows.ts";

export interface Program {
  /** A script for Bun, by its full path. */
  script: string;
  args: string[];
  /** Its working folder. */
  folder: string;
}

const apart = { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true, windowsHide: true } as const;

const empty = process.platform === "win32" ? "\\\\.\\NUL" : "/dev/null";

/** With these Bun uses no .env, bunfig.toml and tsconfig.json of its working folder, as in the first line of `cli.ts`. */
export const aloneFlags = ["--no-env-file", `--config=${empty}`, `--tsconfig-override=${empty}`];

const commandOf = ({ script, args }: Program) => [process.execPath, ...aloneFlags, script, ...args];

export async function startDetached(program: Program): Promise<void> {
  const step = { script: join(import.meta.dir, "detached-step.ts"), args: [program.script, ...program.args] };
  const { exited } = Bun.spawn(commandOf({ ...step, folder: program.folder }), {
    ...apart,
    cwd: program.folder,
    env: ownEnvironment(),
  });
  const exitCode = await exited;
  if (exitCode !== 0) throw new Error(`The step that starts ${program.script} ended with exit code ${exitCode}`);
}

/**
 * What a program needs of the system, and nothing else of the caller's: no settings of Bun, no secrets, and the same
 * for everybody who starts it. Above all no KIROKIU_RUN: what is left of a lost run is found by it, and ended.
 */
function ownEnvironment(): Record<string, string> {
  const names = [
    ...["PATH", "HOME", "USER", "LANG", "TMPDIR", "TEMP", "TMP"],
    ...["SystemRoot", "SystemDrive", "windir", "USERPROFILE", "USERNAME", "APPDATA", "LOCALAPPDATA", "PATHEXT"],
  ];
  return Object.fromEntries(names.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
}

/** The second step, in a process of its own. */
export function startFromStep(program: Program): void {
  if (process.platform === "win32") return startOnWindows(program);
  Bun.spawn(commandOf(program), { ...apart, cwd: program.folder }).unref();
}

function startOnWindows(program: Program): void {
  const limits = limitsOfJob();
  const allowsBreakaway = 0x800 | 0x1000;
  const endsWithJob = 0x2000;
  if (limits & allowsBreakaway) createProcess(program, 0x01000000);
  else if (limits & endsWithJob) createThroughWmi(program);
  else createProcess(program, 0);
}

/** The flags of the innermost job that this process is in, or 0 if it is in none. */
function limitsOfJob(): number {
  const inJob = new Int32Array(1);
  kernel32().IsProcessInJob(kernel32().GetCurrentProcess(), 0n, ptr(inJob));
  if (!inJob[0]) return 0;
  const extendedLimits = 9;
  const info = new DataView(new ArrayBuffer(144));
  if (!kernel32().QueryInformationJobObject(0n, extendedLimits, ptr(info), info.byteLength, null)) return 0;
  return info.getUint32(16, true);
}

/** `Bun.spawn` can't leave a job. This also passes on no handles, so that no pipe of the caller is kept open. */
function createProcess(program: Program, breakaway: number): void {
  const newGroup = 0x200;
  const noConsole = 0x8;
  const startup = new DataView(new ArrayBuffer(104));
  startup.setUint32(0, startup.byteLength, true);
  const created = new BigInt64Array(3);
  const flags = breakaway | newGroup | noConsole;
  const line = wide(commandLine(commandOf(program)));
  const folder = wide(program.folder);
  if (!kernel32().CreateProcessW(null, ptr(line), null, null, 0, flags, null, ptr(folder), ptr(startup), ptr(created))) {
    throw new Error("CreateProcessW failed");
  }
  kernel32().CloseHandle(created[0]!);
  kernel32().CloseHandle(created[1]!);
}

/** Processes that WMI starts are in nobody's job. It takes seconds, so only where nothing else gets out. */
function createThroughWmi(program: Program): void {
  const script = [
    "$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance()",
    "$startup.ShowWindow = 0",
    "exit ([wmiclass]'Win32_Process').Create($env:KIROKIU_LINE, $env:KIROKIU_FOLDER, $startup).ReturnValue",
  ].join("; ");
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  const { exitCode } = Bun.spawnSync([powershell, "-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    env: { ...process.env, KIROKIU_LINE: commandLine(commandOf(program)), KIROKIU_FOLDER: program.folder },
  });
  if (exitCode !== 0) throw new Error(`WMI could not start it: ${exitCode}`);
}

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

/** Windows passes one line on, which the program takes apart again: backslashes count double only before a quote. */
export function commandLine(words: readonly string[]): string {
  return words.map((word) => `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`).join(" ");
}
