// The process of a service for tests. It is the real one, only with less patience and always the same computer, as the
// one that the tests run on may be busy. Nothing but a script can set that.

import { enter } from "../../src/service/entry.ts";

await enter({ beginningMs: 400, tickMs: 100, computer: () => ({ processors: 8, freeMemoryGiB: 64 }) });
