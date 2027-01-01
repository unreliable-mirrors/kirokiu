// Stands in for `hold`: measures the program that started it until its input closes, and then prints the last report.

import { measureCaller } from "../../src/runner/measure-caller.ts";
import type { Use } from "../../src/service/protocol.ts";
import { burn } from "./burn.ts";

let last: Use | null = null;
const stop = measureCaller(Number(process.argv[2] ?? process.ppid), (use) => (last = use));
console.log("measuring");
// Its own share, which must not be counted.
const own = Buffer.alloc(200 * 2 ** 20, 7);
burn(0.5);
for await (const _ of Bun.stdin.stream());
stop();
console.log(JSON.stringify({ last, own: own.length }));
