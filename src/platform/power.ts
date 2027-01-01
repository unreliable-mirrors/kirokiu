// Whether the computer is plugged in, and how full its battery is.

import { dlopen, ptr } from "bun:ffi";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { kernel32 } from "./windows.ts";

export interface Power {
  isPluggedIn: boolean;
  /** Of the battery. */
  percent: number;
}

/** Null if there is no battery, or nobody knows. */
export async function readPower(): Promise<Power | null> {
  if (process.platform === "win32") return ofWindows(statusOfWindows());
  return process.platform === "darwin" ? ofPmset(await pmset()) : ofSupplies("/sys/class/power_supply");
}

function statusOfWindows(): Uint8Array {
  const status = new Uint8Array(12);
  if (!kernel32().GetSystemPowerStatus(ptr(status))) throw new Error("Windows doesn't tell its power status");
  return status;
}

/** A SYSTEM_POWER_STATUS. */
export function ofWindows([line, flag, percent]: Uint8Array): Power | null {
  const [offline, noBattery, unknown] = [0, 128, 255];
  if (flag! & noBattery || percent === unknown) return null;
  return { isPluggedIn: line !== offline, percent: percent! };
}

async function pmset(): Promise<string> {
  const child = Bun.spawn(["/usr/bin/pmset", "-g", "batt"], { stdin: "ignore", stderr: "ignore", timeout: 5_000 });
  return new Response(child.stdout).text();
}

/** What `pmset -g batt` prints. */
export function ofPmset(text: string): Power | null {
  const percents = [...text.matchAll(/\t(\d+)%;/g)].map(([, percent]) => Number(percent));
  if (percents.length === 0) return null;
  return { isPluggedIn: !/drawing from '(Battery|UPS) Power'/.test(text), percent: Math.max(...percents) };
}

/** The folder in which Linux has one for each battery, and mostly one for each plug. */
export function ofSupplies(folder: string): Power | null {
  const read = (...path: string[]) => {
    try {
      return readFileSync(join(folder, ...path), "latin1").trim();
    } catch {
      return null;
    }
  };
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return null;
  }
  // Those of a mouse or a headset say `Device`.
  const ofComputer = names.filter((name) => read(name, "scope") !== "Device");
  const batteries = ofComputer.filter((name) => read(name, "type") === "Battery" && read(name, "capacity") !== null);
  if (batteries.length === 0) return null;
  const isOnline = ofComputer.some((name) => Number(read(name, "online") ?? 0) > 0);
  const isUsed = batteries.some((name) => read(name, "status") === "Discharging");
  return { isPluggedIn: isOnline || !isUsed, percent: Math.max(...batteries.map((name) => Number(read(name, "capacity")))) };
}

/**
 * Whether this is a Windows laptop with Modern Standby. On battery Windows ends requests to stay awake there, 5 minutes
 * after the time at which it would have gone to sleep.
 */
export function endsRequestsOnBattery(): boolean {
  if (process.platform !== "win32" || ofWindows(statusOfWindows()) === null) return false;
  const { symbols } = dlopen("powrprof.dll", { GetPwrCapabilities: { args: ["ptr"], returns: "i32" } });
  const capabilities = new Uint8Array(76);
  // AoAc. The documentation has 4 more bytes before it, which are only in versions before Windows XP.
  const sleepsInS0 = 20;
  return symbols.GetPwrCapabilities(ptr(capabilities)) !== 0 && capabilities[sleepsInS0] === 1;
}
