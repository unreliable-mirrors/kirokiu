// The files in kirokiu's folder through which commands and the service find each other.

import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePrivateFolder } from "../platform/private-folder.ts";
import { lives, type ProcessId } from "../platform/process.ts";
import type { RunId } from "../scheduler/types.ts";
import { parseObject } from "./protocol.ts";

/** `service.json`: how to reach the service. */
export interface ServiceInfo extends ProcessId {
  port: number;
  version: string;
  token: string;
}

/** `service-error.json`: why the last one that tried couldn't start. */
export interface StartError {
  at: number;
  message: string;
}

export const databaseFile = (home: string) => join(home, "kirokiu.db");
export const logsFolder = (home: string) => join(home, "logs");
export const runLogFile = (home: string, run: RunId) => join(logsFolder(home), `${run}.log`);
export const serviceLogFile = (home: string) => join(home, "service.log");
/** What `kirokiu open` lets the browser open. */
export const openFile = (home: string) => join(home, "open.html");
const pauseFile = (home: string) => join(home, "paused");
export const serviceInfoFile = (home: string) => join(home, "service.json");
const errorFile = (home: string) => join(home, "service-error.json");

export function makeHome(home: string): void {
  makePrivateFolder(home);
  makePrivateFolder(logsFolder(home));
}

/**
 * The service that runs now, or null. A file that a killed service left behind says nothing: its process id may
 * belong to another program by now, and so may its port, which must never be sent the token.
 */
export function readLiveService(home: string): ServiceInfo | null {
  const info = read(serviceInfoFile(home));
  if (!info) return null;
  const { pid, started, port, version, token } = info;
  if (typeof pid !== "number" || typeof port !== "number") return null;
  if (typeof started !== "string" || typeof version !== "string" || typeof token !== "string") return null;
  return lives({ pid, started }) ? { pid, started, port, version, token } : null;
}

export const writeServiceInfo = (home: string, info: ServiceInfo) => write(serviceInfoFile(home), info);
/** False once somebody has deleted it, and most often the whole folder with it. Then no command can find the service. */
export const hasServiceInfo = (home: string) => statSync(serviceInfoFile(home), { throwIfNoEntry: false }) !== undefined;
export const removeServiceInfo = (home: string) => rmSync(serviceInfoFile(home), { force: true });

/** Since when the queue is paused, or null. A file of its own, so that whoever finds the queue stopped can see why. */
export const readPause = (home: string): number | null =>
  statSync(pauseFile(home), { throwIfNoEntry: false })?.mtimeMs ?? null;

export function writePause(home: string, since: number | null): void {
  if (since === null) return rmSync(pauseFile(home), { force: true });
  writeFileSync(pauseFile(home), "A person paused the queue on the dashboard: kirokiu open\n", { mode: 0o600 });
}

export function readStartError(home: string): StartError | null {
  const error = read(errorFile(home));
  if (typeof error?.at !== "number" || typeof error.message !== "string") return null;
  return { at: error.at, message: error.message };
}

export const writeStartError = (home: string, error: StartError) => write(errorFile(home), error);
export const removeStartError = (home: string) => rmSync(errorFile(home), { force: true });

function read(path: string): Record<string, unknown> | null {
  try {
    return parseObject(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Whoever reads it sees the old one or the new one, and never half of it. */
function write(path: string, content: object): void {
  const draft = `${path}.${process.pid}`;
  writeFileSync(draft, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(draft, path);
    } catch (error) {
      // Windows refuses it while somebody reads the old one.
      if (attempt === 20) {
        rmSync(draft, { force: true });
        throw error;
      }
      Bun.sleepSync(10);
    }
  }
}
