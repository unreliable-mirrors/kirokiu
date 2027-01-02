// Starts `shown.ts` as a command starts the service, and lives on: `bun caller.ts <home> <job>`. On Windows it can be
// in a job that ends everything in it: `closed` lets nobody out, `open` does, and `runner` is closed but opens for
// the start, as a runner does with its own. It has the lower priority of a command in a run.

import { dlopen, ptr } from "bun:ffi";
import { setPriority } from "node:os";
import { join } from "node:path";
import { startDetached } from "../../src/platform/detached.ts";

const [home = "", job = "none"] = process.argv.slice(2);
const endsAll = 0x2000;
const allowsBreakaway = 0x800;

setPriority(10);
const start = () => startDetached({ script: join(import.meta.dir, "shown.ts"), args: [home], folder: home });

if (job === "none") {
  await start();
} else {
  const { symbols } = dlopen("kernel32.dll", {
    CreateJobObjectW: { args: ["ptr", "ptr"], returns: "i64" },
    SetInformationJobObject: { args: ["i64", "i32", "ptr", "u32"], returns: "i32" },
    AssignProcessToJobObject: { args: ["i64", "i64"], returns: "i32" },
    GetCurrentProcess: { args: [], returns: "i64" },
  });
  const handle = symbols.CreateJobObjectW(null, null);
  const limit = (flags: number) => {
    const info = new DataView(new ArrayBuffer(144));
    info.setUint32(16, flags, true);
    if (!symbols.SetInformationJobObject(handle, 9, ptr(info), info.byteLength)) throw new Error("No limits");
  };
  limit(job === "open" ? endsAll | allowsBreakaway : endsAll);
  if (!symbols.AssignProcessToJobObject(handle, symbols.GetCurrentProcess())) throw new Error("No job");
  if (job === "runner") limit(endsAll | allowsBreakaway);
  await start();
  if (job === "runner") limit(endsAll);
}
console.log("started");
await Bun.sleep(40_000);
