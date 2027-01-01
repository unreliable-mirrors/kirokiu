// The step between a command and the service that it starts. See `detached.ts`.

import { startFromStep } from "./detached.ts";

const [script, ...args] = process.argv.slice(2);
startFromStep({ script: script!, args, folder: process.cwd() });
process.exit(0);
