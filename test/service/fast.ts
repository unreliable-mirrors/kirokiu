// The process of a service for tests. It is the real one, only with less patience and always the same computer, as the
// one that the tests run on may be busy. Nothing but a script can set that.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { enter } from "../../src/service/entry.ts";
import { bridgeFile } from "./older.ts";
import { testIsOver } from "./over.ts";
import { powerFile } from "./power-file.ts";

// Whatever happens to the test that started it, it never stays behind.
const settings = join(process.argv[2]!, "config.json");
setInterval(() => (existsSync(settings) && readFileSync(settings, "utf8") !== testIsOver) || process.exit(1), 500);
setTimeout(() => process.exit(1), 120_000);

// Never by `config.json`: a real service that somebody starts for this home would then use the real older queue.
const bridge = bridgeFile(process.argv[2]!);
/** A battery that a test makes up. */
const power = powerFile(process.argv[2]!);
await enter({
  beginningMs: 400,
  tickMs: 100,
  computer: () => ({ processors: 8, freeMemoryGiB: 64 }),
  power: async () => (existsSync(power) ? JSON.parse(readFileSync(power, "utf8")) : null),
  bridge: () => (existsSync(bridge) ? JSON.parse(readFileSync(bridge, "utf8")) : null),
});
