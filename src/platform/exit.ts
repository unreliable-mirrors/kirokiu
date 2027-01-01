import { kernel32 } from "./windows.ts";

/** Ends this process at once. Bun would cut the code to 8 bits, and 256 would say that all went well. */
export function exitWith(code: number): never {
  if (process.platform === "win32" && code > 255) kernel32().ExitProcess(code);
  process.exit(code);
}
