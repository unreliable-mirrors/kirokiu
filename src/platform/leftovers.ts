// What a run left behind when its runner was killed by force, on macOS and Linux. It is found by the mark that the
// runner gave its command, `KIROKIU_RUN=<id>` in the environment, which children inherit. On Windows the job of the
// runner has ended everything already. See ADR 0006.

import { dlopen, ptr } from "bun:ffi";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Ends every process of this user that belongs to the run. False if some are still there.
 *
 * Two homes may have a run with the same number, such as the real one and that of a test. So the home has to be the
 * same as well: a process without KIROKIU_HOME belongs to the usual one.
 */
export function endLeftovers(run: number, home: string): boolean {
  if (process.platform === "win32") return true;
  // Again and again, as some may have started others meanwhile, and they need some milliseconds to end.
  for (let attempt = 0; attempt < 5; attempt++) {
    const left = ownProcesses().filter((pid) => pid !== process.pid && belongsTo(pid, run, home));
    if (left.length === 0) return true;
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has ended by itself.
      }
    }
    Bun.sleepSync(10);
  }
  return false;
}

export function belongsTo(pid: number, run: number, home: string): boolean {
  const environment = environmentOf(pid);
  const valueOf = (name: string) => environment.find((each) => each.startsWith(`${name}=`))?.slice(name.length + 1);
  if (valueOf("KIROKIU_RUN") !== String(run)) return false;
  return resolve(valueOf("KIROKIU_HOME") || join(homedir(), ".kirokiu")) === resolve(home);
}

export const ownProcesses = () => (process.platform === "darwin" ? ownProcessesOnMac() : ownProcessesOnLinux());

/** Empty if it can't be read, as the process has ended. */
export function environmentOf(pid: number): string[] {
  if (process.platform === "darwin") return wordsOnMac(pid).environment;
  try {
    return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
  } catch {
    return [];
  }
}

function ownProcessesOnLinux(): number[] {
  const user = process.getuid!();
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name) && statSync(`/proc/${name}`, { throwIfNoEntry: false })?.uid === user)
    .map(Number);
}

const openMac = () =>
  dlopen("libSystem.B.dylib", {
    proc_listpids: { args: ["u32", "u32", "ptr", "i32"], returns: "i32" },
    sysctl: { args: ["ptr", "u32", "ptr", "ptr", "ptr", "u64"], returns: "i32" },
  }).symbols;
let mac: ReturnType<typeof openMac> | undefined;

function ownProcessesOnMac(): number[] {
  const ofUser = 4;
  const pids = new Int32Array(32 * 1024);
  mac ??= openMac();
  const bytes = mac.proc_listpids(ofUser, process.getuid!(), ptr(pids), pids.byteLength);
  return [...pids.subarray(0, bytes / 4)].filter((pid) => pid > 0);
}

/** What the program was started with. Both are empty if it can't be read. */
export function wordsOnMac(pid: number): { command: string[]; environment: string[] } {
  const [kernel, argumentsAndEnvironment] = [1, 49];
  const question = new Int32Array([kernel!, argumentsAndEnvironment!, pid]);
  const answer = new Uint8Array(1024 * 1024);
  const size = new BigUint64Array([BigInt(answer.length)]);
  mac ??= openMac();
  if (mac.sysctl(ptr(question), 3, ptr(answer), ptr(size), null, 0) !== 0) return { command: [], environment: [] };
  // The number of arguments, the path of the program, some zero bytes, the arguments, and then the environment.
  const count = new DataView(answer.buffer).getInt32(0, true);
  const words = Buffer.from(answer.buffer, 4, Math.max(0, Number(size[0]) - 4)).toString("utf8").split("\0");
  const firstArgument = words.findIndex((word, i) => i > 0 && word !== "");
  if (firstArgument < 0) return { command: [], environment: [] };
  return { command: words.slice(firstArgument, firstArgument + count), environment: words.slice(firstArgument + count) };
}
