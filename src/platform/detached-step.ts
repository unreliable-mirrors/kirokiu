// The step between a command and the service that it starts. See `detached.ts`.

import { startFromStep } from "./detached.ts";
import { beOrdinary } from "./priority.ts";

const [script, ...args] = process.argv.slice(2);
// The command may be a part of a run, and the service is there for all of them.
beOrdinary();
startFromStep({ script: script!, args, folder: process.cwd() });
process.exit(0);
