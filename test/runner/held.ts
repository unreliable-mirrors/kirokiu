// A script that does its work itself, and is measured from the middle on: `bun held.ts [MiB]`. It prints the last
// report, how much processor time it and its child had from then on, and whether both went on after it.

import { join } from "node:path";
import { lives, startOf } from "../../src/platform/process.ts";
import { burn, usedSeconds } from "./burn.ts";

const script = (name: string) => [process.execPath, join(import.meta.dir, name)];

burn(0.7);
const holder = Bun.spawn(script("holder.ts"), { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
const lines = holder.stdout.pipeThrough(new TextDecoderStream()).getReader();
await lines.read();

const before = usedSeconds();
const worker = Bun.spawn([...script("use.ts"), process.argv[2] ?? "0", "0.6", "2600"], { stdout: "pipe", stderr: "inherit" });
const sleeper = Bun.spawn([process.execPath, "-e", "await Bun.sleep(40_000)"], { stdio: ["ignore", "ignore", "ignore"] });
const sleeps = { pid: sleeper.pid, started: startOf(sleeper.pid)! };
burn(0.6);
const ofWorker = Number(await new Response(worker.stdout).text());
// One after another: what each one used is seen only through the one that waited for it.
let ofShort = 0;
for (let i = 0; i < 5; i++) {
  const short = Bun.spawn([...script("use.ts"), "0", "0.2", "0"], { stdout: "pipe", stderr: "inherit" });
  ofShort += Number(await new Response(short.stdout).text());
  await short.exited;
}
const seconds = usedSeconds() - before + ofWorker + ofShort;
holder.stdin.end();
const { value } = await lines.read();
await holder.exited;
await Bun.sleep(100);
console.log(JSON.stringify({ ...JSON.parse(value!), seconds, childLives: lives(sleeps) }));
sleeper.kill("SIGKILL");
await sleeper.exited;
