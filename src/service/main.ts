// The process of the service: `bun main.ts <home folder>`. Only `client.ts` starts it.

import { enter } from "./entry.ts";

await enter();
