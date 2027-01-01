// A run of the older queue, in a process of its own: `bun older-run.ts <folder> <places> <name> [kind]`. It says the
// same as `runner.ts`, and ends its run when it reads `end`.

import type { Kind } from "../../src/scheduler/types.ts";
import { OlderQueue } from "./older.ts";

const [folder = "", places = "", name = "", kind = "ordinary"] = process.argv.slice(2);
const say = (what: object) => process.stdout.write(`${JSON.stringify(what)}\n`);
// Whatever happens to the test that started it, it never stays behind.
setTimeout(() => process.exit(1), 60_000);

const queue = new OlderQueue(folder, Number(places));
void (async () => {
  let isSaid = false;
  while (!queue.look(process.pid, kind as Kind, name)) {
    if (!isSaid) say({ waiting: process.pid });
    isSaid = true;
    await Bun.sleep(30 + Math.random() * 30);
  }
  say({ granted: process.pid });
})();

for await (const _ of console) {
  queue.end(process.pid);
  say({ ended: true });
  process.exit(0);
}
