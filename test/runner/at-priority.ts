// Starts a program with another priority than usual: `bun at-priority.ts <priority> <command...>`, with a number of
// `nice`. With `fixed` nobody in there can change the ordinary one, which only a job of Windows can do.

import { dlopen, ptr } from "bun:ffi";
import { setPriority } from "node:os";

const [priority, ...command] = process.argv.slice(2);
if (priority === "fixed") {
  const { symbols } = dlopen("kernel32.dll", {
    CreateJobObjectW: { args: ["ptr", "ptr"], returns: "i64" },
    SetInformationJobObject: { args: ["i64", "i32", "ptr", "u32"], returns: "i32" },
    AssignProcessToJobObject: { args: ["i64", "i64"], returns: "i32" },
    GetCurrentProcess: { args: [], returns: "i64" },
  });
  const job = symbols.CreateJobObjectW(null, null);
  const [extendedLimits, hasPriority, normal] = [9, 0x20, 0x20];
  const info = new DataView(new ArrayBuffer(144));
  info.setUint32(16, hasPriority, true);
  info.setUint32(56, normal, true);
  if (!symbols.SetInformationJobObject(job, extendedLimits, ptr(info), info.byteLength)) throw new Error("No limits");
  if (!symbols.AssignProcessToJobObject(job, symbols.GetCurrentProcess())) throw new Error("No job");
} else {
  setPriority(Number(priority));
}
process.exit(await Bun.spawn(command, { stdio: ["inherit", "inherit", "inherit"] }).exited);
