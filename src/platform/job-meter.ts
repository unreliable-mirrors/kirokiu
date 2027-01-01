// What a job uses on Windows. The system itself adds it up, with all that have ended already: ADR 0006.

import { ptr } from "bun:ffi";
import { KirokiuError } from "../errors.ts";
import { GiB, type TreeUse } from "./tree-use.ts";
import { kernel32 } from "./windows.ts";

const thisProcess = -1n;
const secondsPerTick = 1e-7;

interface Share {
  seconds: number;
  bytes: number;
}
const nothing: Share = { seconds: 0, bytes: 0 };

export class JobMeter {
  #seconds = 0;
  #peak = 0;
  /** The peak of the whole job, and what this process had at the look before. */
  #jobPeak = 0;
  #ownBytes = Infinity;

  constructor(
    private readonly job: bigint,
    /** `this-process`: it is in the job, and its own share is taken off. Or the time that the job began with. */
    private readonly without: "this-process" | { seconds: number },
  ) {}

  look(): TreeUse {
    const seconds = jobSeconds(this.job);
    const [now, jobPeak] = jobMemory(this.job);
    const own = this.without === "this-process" ? ownShare() : { ...nothing, ...this.without };
    this.#seconds = Math.max(this.#seconds, seconds - own.seconds);
    if (jobPeak > this.#jobPeak) {
      // It was reached since the last look. What this process had then isn't known, so the smaller one of the two.
      this.#peak = Math.max(this.#peak, jobPeak - Math.min(own.bytes, this.#ownBytes));
      this.#jobPeak = jobPeak;
    }
    this.#ownBytes = own.bytes;
    return {
      processorSeconds: this.#seconds,
      memoryGiB: Math.max(0, now - own.bytes) / GiB,
      peakMemoryGiB: this.#peak / GiB,
    };
  }
}

/** Of all that are or were in it. */
export function jobSeconds(job: bigint): number {
  const times = query(job, 1, 48);
  return Number(times.getBigUint64(0, true) + times.getBigUint64(8, true)) * secondsPerTick;
}

/** Committed by all in it: now, and at most. */
function jobMemory(job: bigint): [number, number] {
  const memory = query(job, 28, 16);
  return [Number(memory.getBigUint64(0, true)), Number(memory.getBigUint64(8, true))];
}

function query(job: bigint, what: number, size: number): DataView {
  const answer = new DataView(new ArrayBuffer(size));
  if (!kernel32().QueryInformationJobObject(job, what, ptr(answer), size, null)) throw new Error("The job can't be read");
  return answer;
}

function ownShare(): Share {
  const times = new BigUint64Array(4);
  const memory = new DataView(new ArrayBuffer(80));
  memory.setUint32(0, memory.byteLength, true);
  const { GetProcessTimes, K32GetProcessMemoryInfo } = kernel32();
  const isRead =
    GetProcessTimes(thisProcess, ptr(times), ptr(times, 8), ptr(times, 16), ptr(times, 24)) &&
    K32GetProcessMemoryInfo(thisProcess, ptr(memory), memory.byteLength);
  if (!isRead) throw new Error("What kirokiu itself uses can't be read");
  return { seconds: Number(times[2]! + times[3]!) * secondsPerTick, bytes: Number(memory.getBigUint64(72, true)) };
}

/**
 * Puts somebody else's process in a job that ends nothing, only to measure it. What it starts from then on is in the
 * job too, and may leave it. The process stays in it until it ends, also when nobody looks any more.
 */
export function meterFor(pid: number): { look(): TreeUse; close(): void } {
  const { CreateJobObjectW, SetInformationJobObject, AssignProcessToJobObject, OpenProcess, CloseHandle } = kernel32();
  const allowsBreakaway = 0x800;
  const limits = new DataView(new ArrayBuffer(144));
  limits.setUint32(16, allowsBreakaway, true);
  const mayAssign = 0x101;
  const handle = OpenProcess(mayAssign, 0, pid);
  const job = BigInt(CreateJobObjectW(null, null));
  const isIn =
    handle && job && SetInformationJobObject(job, 9, ptr(limits), limits.byteLength) && AssignProcessToJobObject(job, handle);
  if (handle) CloseHandle(handle);
  if (!isIn) {
    if (job) CloseHandle(job);
    throw new KirokiuError(`Windows doesn't let process ${pid} be measured`);
  }
  // The job takes over the time that the process has used already.
  const meter = new JobMeter(job, { seconds: jobSeconds(job) });
  return { look: () => meter.look(), close: () => void CloseHandle(job) };
}
