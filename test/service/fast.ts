// The process of a service for tests. It is the real one, only with less patience and always the same computer, as the
// one that the tests run on may be busy. Nothing but a script can set that.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { enter } from "../../src/service/entry.ts";

// Whatever happens to the test that started it, it never stays behind.
const settings = join(process.argv[2]!, "config.json");
setInterval(() => existsSync(settings) || process.exit(1), 500);
setTimeout(() => process.exit(1), 120_000);

await enter({ beginningMs: 400, tickMs: 100, computer: () => ({ processors: 8, freeMemoryGiB: 64 }) });
