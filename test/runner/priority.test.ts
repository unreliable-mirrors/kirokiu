// Runs give way to the person's own programs, and nothing else of kirokiu does. How much that changes on a busy
// computer is for `scripts/priority-effect.ts`: here it would depend on what else the computer does.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { priorityOf } from "../../src/platform/priority.ts";
import { examine } from "../../src/setup/doctor.ts";
import { Computer } from "../setup/computer.ts";
import { kirokiu, outcome, until, World } from "../service/world.ts";

const onWindows = process.platform === "win32";
const script = (name: string, ...words: string[]) => [process.execPath, join(import.meta.dir, name), ...words];
const child = (...words: string[]) => script("child.ts", ...words);
const at = (priority: number | "fixed", ...command: string[]) => script("at-priority.ts", String(priority), ...command);
const run = (...command: string[]) => [...kirokiu, "run", "x", "--", ...command];
const atOnce = { CI: "1" };

/** Whoever has a lower priority may go back to the ordinary one. */
const mayGoBack = onWindows || process.getuid!() === 0;
/** Of the runners here. What calls the tests may be a run itself, or higher than usual, as on GitHub's macOS. */
const own = mayGoBack ? 0 : Math.max(0, priorityOf(process.pid)!);
const lower = Math.max(10, own);

describe.concurrent("the priority of a run", () => {
  test("the command and all that it starts have a lower one; the runner, the watchdog and the service don't", async () => {
    await using world = await World.open();
    const service = await world.readyService();
    world.spawn(at(own, ...run(...child("tree"))));
    const { command, child: grandchild, apart } = await until("the tree", () => {
      const all = world.children();
      return all.command && all.child && all.apart && all;
    });
    const priorities = [command, grandchild, apart].map((one) => priorityOf(one!.pid));
    expect(priorities).toEqual([lower, lower, lower]);
    expect(priorityOf(service.pid)).toBeLessThanOrEqual(own);
    const runner = world.rows()[0]!;
    // On Windows it is lower itself while it starts the command, which may be there before that is over.
    await until("the runner's own priority", () => priorityOf(runner.pid) === own);
    if (!onWindows) {
      const table = Bun.spawnSync(["ps", "-A", "-o", "nice=,args="]).stdout.toString().split("\n");
      const watchdogs = table.filter((line) => line.includes("read group") && line.includes(` ${runner.pid} `));
      expect(watchdogs.map((line) => parseInt(line))).toEqual([own]);
    }
    // Linux has it once more for the whole session, if it divides the processors among them.
    const session = `/proc/${command!.pid}/autogroup`;
    if (existsSync(session)) await until("the session", () => / nice 10$/.test(readFileSync(session, "utf8").trim()));
  }, 60_000);

  test("it is there from the command's first moment", async () => {
    await using world = await World.open();
    // This is the first thing that they do, and nobody waits for them.
    const command = onWindows ? child("priority") : ["sh", "-c", "ps -o nice= -p $$ & wait"];
    for (let i = 0; i < 5; i++) {
      const { stdout } = await outcome(world.spawn(run(...command), atOnce));
      expect(stdout.trim()).toBe(String(lower));
    }
  }, 60_000);

  test("one that is lower already is never raised, and a run inside another one isn't lowered twice", async () => {
    await using world = await World.open();
    const spawned = [at(19, ...run(...child("priority"))), at(own, ...run(...run(...child("priority"))))];
    const [lowest, inner] = await Promise.all(spawned.map((words) => outcome(world.spawn(words, atOnce))));
    expect(lowest).toEqual({ exitCode: 0, stdout: "19", stderr: "" });
    expect(inner).toEqual({ exitCode: 0, stdout: String(lower), stderr: "" });
  }, 60_000);

  test.if(process.platform === "darwin")("macOS takes the work of a run for utility, and that of one in the background stays there", async () => {
    await using world = await World.open();
    const look = ["sh", "-c", "ps -o pri= -p $$"];
    const spawned = [run(...look), ["taskpolicy", "-c", "background", ...run(...look)]];
    const [usual, background] = await Promise.all(spawned.map((words) => outcome(world.spawn(words, atOnce))));
    // Ordinary programs have 31. What GitHub's own program starts has 20 too, so there only the second says something.
    expect(Number(usual!.stdout)).toBeWithin(10, 21);
    expect(Number(background!.stdout)).toBeWithin(0, 5);
  }, 60_000);

  test.if(onWindows)("the runner has its own one back right after the start, also a higher one and after a failure", async () => {
    const code = `
      import { getPriority, setPriority } from "node:os";
      import { atLowerPriority } from ${JSON.stringify(join(import.meta.dir, "../../src/platform/priority.ts"))};
      import { kernel32 } from ${JSON.stringify(join(import.meta.dir, "../../src/platform/windows.ts"))};
      const look = () => [getPriority(), kernel32().GetThreadPriority(kernel32().GetCurrentThread())];
      const seen = [];
      for (const own of [-7, 0]) {
        setPriority(own);
        seen.push(atLowerPriority(look), look());
        try { atLowerPriority(() => { throw 0; }); } catch {}
        seen.push(look());
      }
      console.log(JSON.stringify(seen));`;
    const { stdout } = Bun.spawnSync([process.execPath, "-e", code]);
    // The thread that starts the command is 2 higher within its process, which makes it an ordinary one even then.
    expect(JSON.parse(stdout.toString())).toEqual([[10, 2], [-7, 0], [-7, 0], [10, 2], [0, 0], [0, 0]]);
  });

  test("if it can't be set, the run goes on with the ordinary one", async () => {
    await using world = await World.open();
    const spawned = onWindows
      ? world.spawn(at("fixed", ...run(...child("priority", "7"))), atOnce)
      : world.spawn([process.execPath, "--preload", join(import.meta.dir, "untimely.ts"), ...kirokiu.slice(1), "run", "x", "--", ...child("priority", "7")], {
          ...atOnce,
          UNTIMELY: "no-nice",
        });
    expect(await outcome(spawned)).toEqual({ exitCode: 7, stdout: String(onWindows ? 0 : priorityOf(process.pid)), stderr: "" });
  }, 60_000);

  test("a service that is started from inside a run has the ordinary one, or says that it couldn't get it", async () => {
    await using world = await World.open();
    expect(await world.spawn(run(...child("service")), atOnce).exited).toBe(0);
    const { pid } = await world.found();
    expect(priorityOf(pid)).toBe(mayGoBack ? 0 : lower);
    using computer = new Computer();
    const findings = await examine({ ...computer.places, home: world.home }, computer.root);
    const told = [await world.log(), ...findings.map(({ what }) => what)].filter((text) => text.includes("has a lower priority"));
    expect(told).toHaveLength(mayGoBack ? 0 : 2);
  }, 60_000);

  test.if(!onWindows)("the command sees its own name as before, and isn't looked for in the working folder", async () => {
    await using world = await World.open();
    const show = async (name: string, PATH = process.env.PATH!) => {
      const command = [name, "-c", 'echo "$0"'];
      return (await outcome(world.spawn(run(...command), { ...atOnce, PATH }, "/bin"))).stdout.trim();
    };
    expect(await show("sh")).toBe("sh");
    expect(await show("./sh")).toBe("./sh");
    expect(await show("sh", `:${process.env.PATH}`)).toMatch(/^\/.*\/sh$/);
  }, 60_000);
});
