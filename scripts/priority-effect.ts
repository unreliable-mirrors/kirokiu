// How much runs give way to the person's own programs: `bun scripts/priority-effect.ts <cli.ts> [<cli.ts>...]`, with the
// `src/cli.ts` of each copy of kirokiu that is to be compared. By turns a run of each keeps all processors busy, while
// two ordinary programs want something too. Then each runs something alone, to see what it costs when nobody else wants
// anything. It takes less than a minute for two copies, uses no service, and ends by itself.

import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { aloneFlags } from "../src/platform/detached.ts";
import { beOrdinary } from "../src/platform/priority.ts";

const [what = "", ...words] = process.argv.slice(2);
const seconds = 3;
let sum = 0;
const work = (rounds: number) => {
  for (let i = 0; i < rounds; i++) sum = (sum + i) | 0;
};

if (what === "busy") {
  // So many processes of a run, which never outlive the measurement by much.
  const others = Array.from({ length: Number(words[0]) - 1 }, () => Bun.spawn([process.execPath, import.meta.path, "busy", "1"], { stdio: ["ignore", "ignore", "inherit"] }));
  if (others.length > 0) console.log("busy");
  const endAt = performance.now() + (seconds + 2) * 1000;
  while (performance.now() < endAt) work(1e6);
} else if (what === "wants-one") {
  // Something that computes: how much of one processor it gets.
  const [beganAt, before] = [performance.now(), process.cpuUsage()];
  while (performance.now() - beganAt < seconds * 1000) work(1e5);
  const { user, system } = process.cpuUsage(before);
  console.log((user + system) / 1000 / (performance.now() - beganAt));
} else if (what === "wakes") {
  // Something that answers a person: how late it has done 2 ms of work that come up every 20 ms.
  const late: number[] = [];
  const endAt = performance.now() + seconds * 1000;
  while (performance.now() < endAt) {
    const beganAt = performance.now();
    Bun.sleepSync(20);
    work(2e6);
    late.push(performance.now() - beganAt - 20);
  }
  late.sort((a, b) => a - b);
  console.log(late[Math.floor(late.length / 2)], late[Math.floor(late.length * 0.95)]);
} else if (what === "task") {
  work(1.5e9);
} else {
  await compare([what, ...words]);
}

async function compare(copies: string[]): Promise<void> {
  // What calls this may be lower, as on GitHub's Windows.
  beOrdinary();
  const folder = mkdtempSync(join(tmpdir(), "kirokiu-effect-"));
  const processors = availableParallelism();
  // As on CI: at once, without a service.
  const env = { ...process.env, CI: "1", KIROKIU_RUN: undefined, KIROKIU_HOME: folder };
  const own = (...role: string[]) => [process.execPath, import.meta.path, ...role];
  const run = (cli: string, command: string[]) => [process.execPath, ...aloneFlags, cli, "run", "effect", "--", ...command];
  /** In sessions of their own, as the programs of a desktop are. */
  const ordinary = async () => {
    const both = ["wants-one", "wakes"].map((role) => Bun.spawn(own(role), { stdio: ["ignore", "pipe", "inherit"], detached: true, windowsHide: true }));
    const [share, late] = await Promise.all(both.map(({ stdout }) => new Response(stdout).text()));
    const [middle, worst] = late!.split(" ").map(Number);
    return { share: Number(share), middle: middle!, worst: worst! };
  };
  try {
    const inUse = await usedProcessors();
    console.log(`${processors} processors, ${inUse.toFixed(1)} of them in use before`);
    if (inUse > processors / 4) console.log("The computer is busy, so this says little");

    const beside = copies.map(() => [] as Awaited<ReturnType<typeof ordinary>>[]);
    show("Ordinary programs beside nothing", [await ordinary()]);
    for (let round = 0; round < 4; round++) {
      for (const [i, cli] of copies.entries()) {
        const busy = Bun.spawn(run(cli, own("busy", String(processors))), { env, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
        // Until all of them are there.
        await busy.stdout.getReader().read();
        await Bun.sleep(500);
        beside[i]!.push(await ordinary());
        busy.kill();
        await busy.exited;
        await Bun.sleep(300);
      }
    }
    for (const [i, cli] of copies.entries()) show(`Beside a run of ${cli}`, beside[i]!);

    for (const role of ["task", "nothing"]) {
      const took = copies.map(() => [] as number[]);
      for (let round = -1; round < (role === "task" ? 5 : 20); round++) {
        for (const [i, cli] of copies.entries()) {
          const beganAt = performance.now();
          const command = role === "task" ? own(role) : [process.execPath, "--version"];
          await Bun.spawn(run(cli, command), { env, stdio: ["ignore", "ignore", "inherit"], windowsHide: true }).exited;
          if (round >= 0) took[i]!.push(performance.now() - beganAt);
        }
      }
      const name = role === "task" ? "A run that computes alone" : "A run that does nothing";
      for (const [i, cli] of copies.entries()) console.log(`${name}, ${cli}: ${spread(took[i]!, 0)} ms`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function show(name: string, all: { share: number; middle: number; worst: number }[]): void {
  const of = (key: keyof (typeof all)[number]) => all.map((one) => one[key]);
  const share = spread(of("share").map((each) => 100 * each), 0);
  console.log(`${name}:\n  ${share}% of one processor\n  2 ms of work done after ${spread(of("middle"), 1)} ms, 95 of 100 within ${spread(of("worst"), 1)} ms`);
}

/** The one in the middle, and the lowest and highest. */
function spread(numbers: number[], digits: number): string {
  const sorted = numbers.toSorted((a, b) => a - b);
  const [low, middle, high] = [sorted[0]!, sorted[Math.floor(sorted.length / 2)]!, sorted.at(-1)!].map((each) => each.toFixed(digits));
  return low === high ? middle! : `${middle} (${low} to ${high})`;
}

async function usedProcessors(): Promise<number> {
  const idle = () => cpus().reduce((all, { times }) => all + times.idle, 0);
  const [beganAt, before] = [performance.now(), idle()];
  await Bun.sleep(1_000);
  return Math.max(0, cpus().length - (idle() - before) / (performance.now() - beganAt));
}
