// The service of `fast.ts`, under the name that a real one has: by that name `service stop` knows it. It hangs for as
// long as a test wants, as if something in it had blocked.

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { hangFile, hangsFile } from "./hang.ts";

const home = process.argv[2]!;
setInterval(() => {
  if (!existsSync(hangFile(home))) return;
  writeFileSync(hangsFile(home), "");
  // Whatever happens to the test, it doesn't stay behind.
  const giveUpAt = Date.now() + 60_000;
  while (existsSync(hangFile(home))) {
    if (Date.now() > giveUpAt) process.exit(1);
    Bun.sleepSync(20);
  }
  rmSync(hangsFile(home), { force: true });
}, 20);

await import("./fast.ts");
