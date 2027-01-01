// `kirokiu hold` with real processes. Each test has its own home folder and service.

import { describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onlyCallsKirokiu } from "../../src/platform/caller.ts";
import { lives } from "../../src/platform/process.ts";
import { projectOf } from "../../src/runner/project.ts";
import { Store } from "../../src/service/database.ts";
import { databaseFile } from "../../src/service/files.ts";
import { addPast } from "../service/past.ts";
import { kirokiu, outcome, until, World } from "../service/world.ts";

const onWindows = process.platform === "win32";
const child = (...words: string[]) => [process.execPath, join(import.meta.dir, "child.ts"), ...words];
const shell = (line: string) => (onWindows ? ["cmd", "/d", "/c", line] : ["sh", "-c", line]);
const states = (world: World) => world.rows().map(({ state }) => state);
const isRunning = (world: World, id: number) => until(`run ${id}`, () => world.rows()[id - 1]?.state === "running");
const idOf = (world: World, id: number) => {
  const { pid, processStarted: started } = world.rows()[id - 1]!;
  return { pid, started };
};

/** Its output once there is some. Whatever comes later is in `rest`. */
async function answerOf(hold: ReturnType<World["spawn"]>) {
  const reader = hold.stdout.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  const rest = async () => {
    let text = "";
    for (let part; !(part = await reader.read()).done; ) text += new TextDecoder().decode(part.value);
    return text;
  };
  return { first, rest };
}

describe.concurrent("kirokiu hold", () => {
  test("says `granted <id>` and nothing else, and keeps the turn until its input closes", async () => {
    await using world = await World.open();
    await world.readyService();
    const hold = world.spawn([...kirokiu, "hold", "x", "--alone"]);
    const { first, rest } = await answerOf(hold);
    expect(first).toBe("granted 1\n");
    hold.stdin.write("what it is told means nothing\n");
    await hold.stdin.flush();
    const next = world.spawn([...kirokiu, "run", "next", "--", ...shell("exit 0")]);
    await until("the next one", () => world.rows().length === 2);
    await Bun.sleep(700);
    expect(world.rows()).toMatchObject([{ state: "running", hold: 1, kind: "alone", name: "x" }, { state: "waiting" }]);
    hold.stdin.end();
    expect(await hold.exited).toBe(0);
    expect({ rest: await rest(), error: await new Response(hold.stderr).text() }).toEqual({ rest: "", error: "" });
    expect(await next.exited).toBe(0);
    expect(states(world)).toEqual(["passed", "passed"]);
    // What its caller used, which is this test.
    expect(world.rows()[0]!.peakMemoryGiB).toBeGreaterThan(0.01);
  }, 60_000);

  test("one that lets go at once and one whose caller is killed leave a heavy sort as heavy as it was", async () => {
    await using world = await World.open();
    const store = new Store(databaseFile(world.home));
    const { project } = projectOf(process.cwd());
    addPast(store, { project, name: "x", minutes: 60, processors: 7, memoryGiB: 8 });
    store.close();
    await world.readyService();
    for (let i = 0; i < 3; i++) {
      const hold = world.spawn([...kirokiu, "hold", "x"]);
      await answerOf(hold);
      hold.stdin.end();
      expect(await hold.exited).toBe(0);
    }
    world.spawn(child("caller", "pipe-detached", ...kirokiu, "hold", "x"));
    await isRunning(world, 5);
    process.kill((await until("the caller", () => world.children().caller)).pid, "SIGKILL");
    await until("the end of the hold", () => world.rows()[4]!.state !== "running");
    expect((await world.kirokiu("run", "x", "--", ...shell("exit 0"))).exitCode).toBe(0);
    expect(states(world)).toEqual(Array(6).fill("passed"));
    const { expectedProcessors, expectedMemoryGiB, expectedMs } = world.rows()[5]!;
    expect({ expectedProcessors, expectedMemoryGiB, expectedMs }).toEqual({
      expectedProcessors: 7,
      expectedMemoryGiB: 8 * 1.1,
      expectedMs: 3_600_000,
    });
  }, 60_000);

  test("while it waits it says so on the error output alone, and closing its input gives the place back", async () => {
    await using world = await World.open();
    await world.readyService();
    world.spawn([...kirokiu, "hold", "first", "--alone"]);
    await isRunning(world, 1);
    const hold = world.spawn([...kirokiu, "hold", "second"]);
    await until("the second", () => world.rows().length === 2);
    await Bun.sleep(300);
    hold.stdin.end();
    const { exitCode, stdout, stderr } = await outcome(hold);
    expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
    expect(stderr).toMatch(/^kirokiu: run 2 waits at place 1: .*\nkirokiu: its input closed before it had a turn, .*\n$/);
    expect(states(world)).toEqual(["running", "stopped"]);
  }, 60_000);

  // Without `-detached` Windows ends it with its caller: then it is the service that sees it.
  for (const [how, where] of [
    ["pipe-detached", "its input closes with it"],
    ["pass-detached", "somebody else keeps its input open"],
  ] as const) {
    // Bun closes the input of a child that ends. So in the second case there is one more between it and this test.
    const call = (world: World) => {
      const caller = child("caller", how, ...kirokiu, "hold", "x");
      world.spawn(how === "pass-detached" ? child("outer", ...caller) : caller);
    };
    const killCaller = async (world: World) =>
      process.kill((await until("the caller", () => world.children().caller)).pid, "SIGKILL");

    test(`its caller is killed by force once it has the turn, and ${where}: the turn is free, and the caller's work goes on`, async () => {
      await using world = await World.open();
      await world.readyService();
      call(world);
      await isRunning(world, 1);
      const { work } = await until("the work", () => world.children().work && world.children());
      const hold = idOf(world, 1);
      await Bun.sleep(700);
      expect(states(world)).toEqual(["running"]);
      await killCaller(world);
      await until("the end of the hold", () => !lives(hold));
      // It said so itself, and wasn't only missed.
      expect(states(world)).toEqual([how === "pipe-detached" ? "passed" : "stopped"]);
      expect(lives(work!)).toBe(true);
    }, 60_000);

    test(`its caller is killed by force while it waits, and ${where}: the place is free, and it never gets a turn`, async () => {
      await using world = await World.open();
      await world.readyService();
      const first = world.spawn([...kirokiu, "hold", "first", "--alone"]);
      await isRunning(world, 1);
      call(world);
      await until("the second", () => world.rows().length === 2);
      const hold = idOf(world, 2);
      await killCaller(world);
      await until("the end of the hold", () => !lives(hold));
      expect(states(world)[1]).toBe("stopped");
      first.stdin.end();
      await first.exited;
      expect(world.rows()[1]!.startedAt).toBeNull();
    }, 60_000);
  }

  test.if(!onWindows)("Ctrl+C that ends its caller first is no success", async () => {
    await using world = await World.open();
    await world.readyService();
    world.spawn(child("caller", "pipe-detached", ...kirokiu, "hold", "x"));
    await isRunning(world, 1);
    const { caller } = await until("the caller", () => world.children().caller && world.children());
    const hold = idOf(world, 1);
    process.kill(caller!.pid, "SIGKILL");
    await Bun.sleep(150);
    process.kill(hold.pid, "SIGINT");
    await until("the end of the hold", () => !lives(hold));
    expect(world.rows()).toMatchObject([{ state: "stopped", exitCode: 130 }]);
  }, 60_000);

  test("the service is killed: it keeps its turn, and the next service hears its end", async () => {
    await using world = await World.open();
    const { pid } = await world.readyService();
    const hold = world.spawn([...kirokiu, "hold", "x"]);
    const { rest } = await answerOf(hold);
    process.kill(pid, "SIGKILL");
    const next = await world.found(pid);
    expect((await next.queue()).running).toMatchObject([{ id: 1, hold: true }]);
    hold.stdin.end();
    expect(await hold.exited).toBe(0);
    expect(await rest()).toBe("");
    expect(states(world)).toEqual(["passed"]);
  }, 60_000);

  test("inside another turn it grants at once with the id of that one, and on CI with 0, without a service", async () => {
    await using world = await World.open();
    for (const [env, id] of [[{ KIROKIU_RUN: "12345" }, "12345"], [{ CI: "true" }, "0"], [{ CI: "1", KIROKIU_RUN: "7" }, "7"]] as const) {
      const hold = world.spawn([...kirokiu, "hold", "x", "--alone"], env);
      const { first, rest } = await answerOf(hold);
      expect(first).toBe(`granted ${id}\n`);
      await Bun.sleep(200);
      expect(hold.exitCode).toBeNull();
      hold.stdin.end();
      expect({ code: await hold.exited, rest: await rest() }).toEqual({ code: 0, rest: "" });
      // What the script starts then doesn't wait either.
      const inner = world.spawn([...kirokiu, "run", "y", "--", ...shell("exit 3")], { KIROKIU_RUN: id });
      expect(await inner.exited).toBe(3);
    }
    expect(existsSync(join(world.home, "service.log"))).toBe(false);
  }, 60_000);

  test("its caller ends, and its input closes a moment later: it has let go, whichever of the two is seen first", async () => {
    await using world = await World.open();
    await world.readyService();
    const worker = world.spawn(child("stay", "worker"));
    const hold = world.spawn([...kirokiu, "hold", "x", "--pid", String(worker.pid)]);
    await isRunning(world, 1);
    worker.kill("SIGKILL");
    // It looks every 500 ms whether the caller lives.
    await Bun.sleep(600);
    hold.stdin.end();
    expect(await hold.exited).toBe(0);
    expect(states(world)).toEqual(["passed"]);
  }, 60_000);

  test("with --pid the turn ends with that program, and one that isn't there gets none", async () => {
    await using world = await World.open();
    await world.readyService();
    const worker = world.spawn(child("stay", "worker"));
    const hold = world.spawn([...kirokiu, "hold", "x", "--pid", String(worker.pid)]);
    await isRunning(world, 1);
    worker.kill("SIGKILL");
    expect(await hold.exited).toBe(1);
    expect(states(world)).toEqual(["stopped"]);
    const none = await world.kirokiu("hold", "x", "--pid", String(worker.pid));
    expect(none).toEqual({ exitCode: 64, stdout: "", stderr: `There is no process ${worker.pid}\nSee: kirokiu hold --help\n` });
  }, 60_000);

  test("if no service can be started it says why, ends with 69, and grants nothing", async () => {
    await using world = await World.open({ port: "none" });
    const { exitCode, stdout, stderr } = await world.kirokiu("hold", "x");
    expect({ exitCode, stdout }).toEqual({ exitCode: 69, stdout: "" });
    expect(stderr).toStartWith("kirokiu: The kirokiu service can't be reached.");
  }, 60_000);
});

describe("who called kirokiu", () => {
  const probe = (world: World) => {
    const path = join(world.home, "probe.ts");
    const caller = JSON.stringify(join(import.meta.dir, "../../src/platform/caller.ts"));
    writeFileSync(path, `import { findCaller } from ${caller};\nconsole.log(findCaller()?.pid);\n`);
    return path;
  };

  test("is the program that started it", async () => {
    await using world = await World.open();
    const script = `const { stdout } = Bun.spawnSync(${JSON.stringify([process.execPath, probe(world)])}); console.log(process.pid, Number(stdout));`;
    const [own, found] = (await outcome(world.spawn([process.execPath, "-e", script]))).stdout.trim().split(" ");
    expect(found).toBe(own!);
  }, 20_000);

  test.if(onWindows)("is the one behind a cmd that does nothing but call kirokiu", async () => {
    await using world = await World.open();
    writeFileSync(join(world.home, "kirokiu.cmd"), `@"${process.execPath}" "${probe(world)}"\r\n`);
    const env = { PATH: `${world.home};${process.env.PATH}` };
    const call = (line: string) => world.spawn(["cmd", "/d", "/s", "/c", `"${line}"`], env, undefined, true);
    expect(Number((await outcome(call("kirokiu hold x"))).stdout)).toBe(process.pid);
    const busy = call("echo first& kirokiu hold x");
    expect(Number((await outcome(busy)).stdout.split("\n")[1])).toBe(busy.pid);
  }, 20_000);

  test.if(onWindows && Bun.which("sh") !== null)("is a script of Git's sh, and not the copy that waits", async () => {
    await using world = await World.open();
    const script = join(world.home, "script.sh");
    const slashes = (path: string) => path.replaceAll("\\", "/");
    writeFileSync(script, `"${slashes(process.execPath)}" "${slashes(probe(world))}"\necho done\n`);
    const sh = world.spawn([Bun.which("sh")!, slashes(script)]);
    expect((await outcome(sh)).stdout).toBe(`${sh.pid}\ndone\n`);
  }, 20_000);

  test("a shell is passed over only if calling kirokiu is all that it does", () => {
    for (const line of [
      'cmd.exe /d /s /c "kirokiu hold x"',
      'C:\\Windows\\system32\\cmd.exe /d /s /c ""C:\\some where\\kirokiu.exe" hold "a name""',
      '"C:\\Program Files\\Git\\usr\\bin\\sh.exe" -c "kirokiu hold x"',
      "cmd.exe /d /s /c kirokiu hold x",
    ]) {
      expect([line, onlyCallsKirokiu(line)]).toEqual([line, true]);
    }
    for (const line of [
      'cmd.exe /d /s /c "kirokiu hold x & bun test"',
      'cmd.exe /d /s /c "bun test"',
      'sh.exe -c "bun test; kirokiu hold x"',
      'sh.exe -c "kirokiu hold x < pipe\nbun test"',
      "sh.exe script.sh",
      "bun.exe kirokiu hold x",
      "bash.exe",
    ]) {
      expect([line, onlyCallsKirokiu(line)]).toEqual([line, false]);
    }
  });
});
