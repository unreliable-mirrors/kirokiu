// How much memory is really free: also what the system only keeps as a cache and gives back when somebody needs it.

import { dlopen, ptr } from "bun:ffi";
import { readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { kernel32 } from "./windows.ts";

const GiB = 2 ** 30;

export interface Memory {
  /** What may still be given to somebody. */
  freeGiB: number;
  /** Physical memory that is in use and can't be taken back. */
  inUseGiB: number;
  /** All that there is, or the limit if that is less. */
  totalGiB: number;
}

interface Bytes {
  free: number;
  inUse: number;
  total: number;
}

export function readMemory(): Memory {
  const { free, inUse, total } = ofThisSystem() ?? { free: freemem(), inUse: totalmem() - freemem(), total: totalmem() };
  return { freeGiB: Math.max(0, free) / GiB, inUseGiB: Math.max(0, inUse) / GiB, totalGiB: total / GiB };
}

export const freeMemoryGiB = (): number => readMemory().freeGiB;

function ofThisSystem(): Bytes | null {
  if (process.platform === "win32") return onWindows();
  return process.platform === "darwin" ? onMac() : onLinux();
}

/** Windows refuses memory when it has promised all it can, even if some is free. So the lower of the two counts. */
function onWindows(): Bytes | null {
  const status = new DataView(new ArrayBuffer(64));
  status.setUint32(0, status.byteLength, true);
  if (!kernel32().GlobalMemoryStatusEx(ptr(status))) return null;
  const at = (offset: number) => Number(status.getBigUint64(offset, true));
  const [total, physical, promisable] = [at(8), at(16), at(32)];
  return { free: Math.min(physical, promisable), inUse: total - physical, total };
}

/** In a container, or wherever else a limit is set, what is left up to that limit counts, if it is less. */
function onLinux(): Bytes | null {
  const info = readText("/proc/meminfo") ?? "";
  const of = (name: string) => Number(info.match(new RegExp(`^${name}:\\s+(\\d+) kB`, "m"))?.[1] ?? NaN) * 1024;
  const computer = { free: of("MemAvailable"), inUse: of("MemTotal") - of("MemAvailable"), total: of("MemTotal") };
  if (Number.isNaN(computer.inUse)) return null;
  return limits().reduce((least, limit) => (limit.free < least.free ? limit : least), computer);
}

/** Of each control group that this process is in, from the inner one to the outer ones. */
function limits(): Bytes[] {
  const groups = readText("/proc/self/cgroup") ?? "";
  const found: Bytes[] = [];
  const look = (root: string, path: string | undefined, [limitFile, useFile, cache]: readonly [string, string, string]) => {
    for (let inner = path; inner !== undefined; inner = inner === "/" ? undefined : dirname(inner)) {
      const folder = join(root, inner);
      const limit = Number(readText(join(folder, limitFile)) ?? NaN);
      const used = Number(readText(join(folder, useFile)) ?? NaN);
      // "max" isn't a number either.
      if (Number.isNaN(limit) || Number.isNaN(used)) continue;
      // Files that were read are in it too, and those not used lately are taken back first.
      const stat = readText(join(folder, "memory.stat")) ?? "";
      const inUse = used - Number(stat.match(new RegExp(`^${cache} (\\d+)$`, "m"))?.[1] ?? 0);
      found.push({ free: limit - inUse, inUse, total: limit });
    }
  };
  look("/sys/fs/cgroup", groups.match(/^0::(\/.*)$/m)?.[1], ["memory.max", "memory.current", "inactive_file"]);
  // The older version of control groups.
  look("/sys/fs/cgroup/memory", groups.match(/^\d+:(?:.*,)?memory(?:,.*)?:(\/.*)$/m)?.[1], [
    "memory.limit_in_bytes",
    "memory.usage_in_bytes",
    "total_inactive_file",
  ]);
  return found;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "latin1");
  } catch {
    return null;
  }
}

function openMac() {
  const { symbols } = dlopen("libSystem.B.dylib", {
    mach_host_self: { args: [], returns: "u32" },
    host_page_size: { args: ["u32", "ptr"], returns: "i32" },
    host_statistics64: { args: ["u32", "i32", "ptr", "ptr"], returns: "i32" },
  });
  const host = symbols.mach_host_self();
  const pageSize = new BigUint64Array(1);
  symbols.host_page_size(host, ptr(pageSize));
  return { symbols, host, pageSize: Number(pageSize[0]) };
}
let mac: ReturnType<typeof openMac> | undefined;

/**
 * As the Activity Monitor counts it: in use is what programs have for themselves, what the system itself holds, and
 * what is compressed. The rest is free, or a copy of files, or something that its owner has given up.
 */
function onMac(): Bytes | null {
  const vmInfo = 4;
  const statistics = new Uint32Array(64);
  const length = new Uint32Array([38]);
  mac ??= openMac();
  if (mac.symbols.host_statistics64(mac.host, vmInfo, ptr(statistics), ptr(length)) !== 0 || !mac.pageSize) return null;
  const [wired, purgeable, compressed, ofPrograms] = [3, 22, 32, 35].map((i) => statistics[i]!) as [number, number, number, number];
  const inUse = (ofPrograms - purgeable + wired + compressed) * mac.pageSize;
  return { free: totalmem() - inUse, inUse, total: totalmem() };
}
