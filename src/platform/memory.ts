// How much memory is really free: also what the system only keeps as a cache and gives back when somebody needs it.

import { dlopen, ptr } from "bun:ffi";
import { readFileSync } from "node:fs";
import { freemem } from "node:os";
import { kernel32 } from "./windows.ts";

const GiB = 2 ** 30;

export function freeMemoryGiB(): number {
  return (freeOnThisSystem() ?? freemem()) / GiB;
}

function freeOnThisSystem(): number | null {
  if (process.platform === "win32") return freeOnWindows();
  return process.platform === "darwin" ? freeOnMac() : freeOnLinux();
}

/** Windows refuses memory when it has promised all it can, even if some is free. So the lower of the two counts. */
function freeOnWindows(): number | null {
  const status = new DataView(new ArrayBuffer(64));
  status.setUint32(0, status.byteLength, true);
  if (!kernel32().GlobalMemoryStatusEx(ptr(status))) return null;
  const physical = Number(status.getBigUint64(16, true));
  const promisable = Number(status.getBigUint64(32, true));
  return Math.min(physical, promisable);
}

function freeOnLinux(): number | null {
  const available = readFileSync("/proc/meminfo", "latin1").match(/^MemAvailable:\s+(\d+) kB/m);
  return available ? Number(available[1]) * 1024 : null;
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

function freeOnMac(): number | null {
  const vmInfo = 4;
  const statistics = new Uint32Array(64);
  const length = new Uint32Array([38]);
  mac ??= openMac();
  if (mac.symbols.host_statistics64(mac.host, vmInfo, ptr(statistics), ptr(length)) !== 0 || !mac.pageSize) return null;
  const [free, , inactive] = statistics;
  return (free! + inactive!) * mac.pageSize;
}
