// Uses a known amount of processor and memory: `bun use.ts <MiB> <processor seconds> <ms> [levels] [wait]`. It
// keeps the memory for that many ms after it has used the time, and takes it only after the wait. With levels, another process does it, as many levels further down. Each one prints
// how much processor time it had by what the system says.

import { burn, usedSeconds } from "./burn.ts";

const [mebibytes = 0, seconds = 0, keepMs = 0, levels = 0, waitMs = 0] = process.argv.slice(2).map(Number);

if (levels > 0) {
  const words = [process.execPath, import.meta.path, mebibytes, seconds, keepMs, levels - 1, waitMs].map(String);
  await Bun.spawn(words, { stdio: ["ignore", "inherit", "inherit"] }).exited;
} else {
  await Bun.sleep(waitMs);
  const memory = Buffer.alloc(mebibytes * 2 ** 20, 7);
  burn(seconds);
  await Bun.sleep(keepMs);
  if (memory.length > 0 && memory[memory.length - 1] !== 7) throw new Error("It was never there");
}
console.log(usedSeconds());
