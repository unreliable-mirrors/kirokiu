// On Windows the runner puts itself in a job that ends all its processes when it closes, and the system closes it when
// the runner is gone. Only then does it start the command, which is born in the job.

import { ptr } from "bun:ffi";
import { exitCodes, KirokiuError } from "../errors.ts";
import { JobMeter } from "./job-meter.ts";
import { atLowerPriority } from "./priority.ts";
import { refused } from "./program.ts";
import { graceMs, type Start, type Started, type Tree } from "./tree.ts";
import type { TreeUse } from "./tree-use.ts";
import { kernel32 } from "./windows.ts";

const endsAll = 0x2000;
const allowsBreakaway = 0x800;

export class TreeOnWindows implements Tree {
  /** Never closed: that would end this process too. */
  #job: bigint | null = null;
  #meter: JobMeter | null = null;
  #exitCode: Promise<number> | null = null;

  start({ program, env, output }: Start): Started {
    this.#enterJob();
    const passes = output === "pass";
    let child;
    try {
      child = atLowerPriority(() =>
        Bun.spawn(program.words, {
          argv0: program.path,
          env,
          stdin: "inherit",
          stdout: passes ? "inherit" : "pipe",
          stderr: passes ? "inherit" : "pipe",
          windowsVerbatimArguments: program.isVerbatim ?? false,
        }),
      );
    } catch (error) {
      throw refused(program, error);
    }
    this.#exitCode = exactExitCode(child);
    const read = (stream: unknown) => (stream instanceof ReadableStream ? stream : null);
    return { pid: child.pid, exitCode: this.#exitCode, output: read(child.stdout), error: read(child.stderr) };
  }

  /**
   * The end of this process would do it. But only once the others are gone has all their output arrived, and is their
   * memory free for the next run.
   */
  async end(isAsked: boolean): Promise<void> {
    if (this.#job === null) return;
    // Ctrl+C reached the command too, and Windows has no other way to ask.
    if (isAsked) await Promise.race([this.#exitCode, Bun.sleep(graceMs)]);
    const giveUpAt = Date.now() + graceMs;
    while (this.#endOthers() > 0 && Date.now() < giveUpAt) await Bun.sleep(5);
  }

  use(): TreeUse {
    return this.#meter!.look();
  }

  async aroundStart(start: () => Promise<void>): Promise<void> {
    const job = this.#job;
    if (job === null) return start();
    limit(job, endsAll | allowsBreakaway);
    try {
      await start();
    } finally {
      limit(job, endsAll);
    }
  }

  #enterJob(): void {
    const { CreateJobObjectW, AssignProcessToJobObject, GetCurrentProcess } = kernel32();
    const job = BigInt(CreateJobObjectW(null, null));
    if (!job || !limit(job, endsAll) || !AssignProcessToJobObject(job, GetCurrentProcess())) {
      throw new KirokiuError(
        "Windows refused a job object, and without it the command could go on after kirokiu. Nothing was run.",
        exitCodes.system,
      );
    }
    this.#job = job;
    this.#meter = new JobMeter(job, "this-process");
  }

  /** Returns how many were still there. */
  #endOthers(): number {
    const { QueryInformationJobObject, OpenProcess, IsProcessInJob, TerminateProcess, CloseHandle } = kernel32();
    const idsOfJob = 3;
    const most = 4096;
    const list = new DataView(new ArrayBuffer(8 + 8 * most));
    // If there are more it says that it failed, and has filled in those that fit.
    QueryInformationJobObject(this.#job!, idsOfJob, ptr(list), list.byteLength, null);
    const count = Math.min(list.getUint32(4, true), most);
    let others = 0;
    for (let i = 0; i < count; i++) {
      const pid = Number(list.getBigUint64(8 + 8 * i, true));
      if (pid === process.pid) continue;
      others++;
      const mayEndAndQuery = 0x1001;
      const handle = OpenProcess(mayEndAndQuery, 0, pid);
      if (!handle) continue;
      // The id may belong to somebody else by now.
      const inJob = new Int32Array(1);
      IsProcessInJob(handle, this.#job!, ptr(inJob));
      if (inJob[0]) TerminateProcess(handle, 1);
      CloseHandle(handle);
    }
    return others;
  }
}

function limit(job: bigint, flags: number): boolean {
  const extendedLimits = 9;
  const info = new DataView(new ArrayBuffer(144));
  info.setUint32(16, flags, true);
  return kernel32().SetInformationJobObject(job, extendedLimits, ptr(info), info.byteLength) !== 0;
}

/** Bun knows only the lowest 8 bits. So it is read from a handle of our own, opened before the process can be gone. */
async function exactExitCode(child: { pid: number; exited: Promise<number> }): Promise<number> {
  const { OpenProcess, GetExitCodeProcess, CloseHandle } = kernel32();
  const queryLimited = 0x1000;
  const handle = OpenProcess(queryLimited, 0, child.pid);
  const rough = await child.exited;
  if (!handle) return rough;
  const exact = new Uint32Array(1);
  const isRead = GetExitCodeProcess(handle, ptr(exact)) !== 0;
  CloseHandle(handle);
  return isRead ? exact[0]! : rough;
}
