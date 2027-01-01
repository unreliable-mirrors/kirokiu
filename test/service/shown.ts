// Stands in for the service: writes down what reached it into its home folder, and lives for a while.

import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { thisProcess } from "../../src/platform/process.ts";

const home = process.argv[2]!;
const path = join(home, "shown.json");
writeFileSync(`${path}.draft`, JSON.stringify({ ...thisProcess(), env: process.env, folder: process.cwd() }));
renameSync(`${path}.draft`, path);
await Bun.sleep(40_000);
