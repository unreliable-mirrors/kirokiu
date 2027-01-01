// A small runner for tests, in a process of its own: `bun runner.ts <name> [kind]`, with KIROKIU_HOME. It prints what
// it hears as lines of JSON, and ends its run when it reads `end <exit code>`.

import { join } from "node:path";
import { KirokiuError } from "../../src/errors.ts";
import { findService } from "../../src/service/client.ts";
import { Turn } from "../../src/service/turn.ts";
import { request } from "./request.ts";

const [name = "test", kind = "ordinary"] = process.argv.slice(2);
const say = (what: object) => process.stdout.write(`${JSON.stringify({ ...what, at: Date.now() })}\n`);

const turn = new Turn(request({ name, kind: kind as "ordinary" }), {
  script: join(import.meta.dir, "fast.ts"),
  onWaiting: ({ id, reasons }) => say({ waiting: id, why: reasons[0]!.type }),
  onConnection: (connected) => say(connected ? { connected: findService()?.pid } : { disconnected: true }),
});
let isEnding = false;
turn.granted.then(
  (id) => say({ granted: id }),
  (error: Error) => {
    if (isEnding) return;
    console.error(error.message);
    process.exit(error instanceof KirokiuError ? error.exitCode : 1);
  },
);

for await (const line of console) {
  isEnding = true;
  const exitCode = Number(line.split(" ")[1]);
  say({ ending: true });
  say({ ended: await turn.end({ result: exitCode === 0 ? "passed" : "failed", exitCode }) });
  process.exit(0);
}
