import * as job from "../platform/job-meter.ts";
import * as processes from "../platform/process-meter.ts";
import type { Use } from "../service/protocol.ts";
import { watch } from "./watch.ts";

/**
 * For `hold`: tells every 2 s what a program that runs already uses from now on, with all that it starts, and returns
 * what stops it. This process doesn't count, and nothing is ever ended. If that program can't be measured, nothing is
 * told.
 */
export function measureCaller(pid: number, report: (use: Use) => void): () => void {
  let meter;
  try {
    meter = process.platform === "win32" ? job.meterFor(pid) : processes.meterFor(pid, process.pid);
  } catch {
    return () => {};
  }
  const { look, close } = meter;
  const stop = watch(look, report);
  return () => {
    stop();
    close();
  };
}
