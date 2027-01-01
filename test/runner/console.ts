// Presses Ctrl+C or Ctrl+Break on Windows: `bun console.ts <0 | 1> <command...>`. It starts the command in its own
// console, presses when it reads a line, and ends with the command's exit code.

import { dlopen, ptr } from "bun:ffi";

const [event, ...command] = process.argv.slice(2);
const { symbols } = dlopen("kernel32.dll", {
  GetConsoleProcessList: { args: ["ptr", "u32"], returns: "u32" },
  SetConsoleCtrlHandler: { args: ["ptr", "i32"], returns: "i32" },
  GenerateConsoleCtrlEvent: { args: ["u32", "u32"], returns: "i32" },
});
// It would reach everybody in the same console.
if (symbols.GetConsoleProcessList(ptr(new Uint32Array(8)), 8) !== 1) throw new Error("This console isn't ours alone");
// Whoever started this may have switched it off, and children get that too.
symbols.SetConsoleCtrlHandler(null, 0);
for (const signal of ["SIGINT", "SIGBREAK"] as const) process.on(signal, () => {});

const child = Bun.spawn(command, { stdio: ["ignore", "inherit", "inherit"] });
for await (const _ of console) {
  if (!symbols.GenerateConsoleCtrlEvent(Number(event), 0)) throw new Error("It can't be pressed");
  break;
}
process.exit(await child.exited);
