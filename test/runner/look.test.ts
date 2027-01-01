// `kirokiu queue`, `tail` and `wait` with real processes. Each test has its own home folder and service.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runLogFile } from "../../src/service/files.ts";
import { codeOf } from "../../src/commands/wait.ts";
import { kirokiu, listener, outcome, until, World } from "../service/world.ts";

const onWindows = process.platform === "win32";
const child = (...words: string[]) => [process.execPath, join(import.meta.dir, "child.ts"), ...words];
const shell = (line: string) => (onWindows ? ["cmd", "/d", "/c", line] : ["sh", "-c", line]);
const run = (name: string, ...command: string[]) => [...kirokiu, "run", name, "--", ...command];
const go = (world: World) => writeFileSync(join(world.home, "go"), "");
const line = (text: string) => text.replaceAll("\r", "");

/** Collects what comes, to look at it before the end. */
function listen(child: ReturnType<World["spawn"]>) {
  const heard = { stdout: "", stderr: "", exitCode: null as number | null };
  const read = async (name: "stdout" | "stderr") => {
    const decoder = new TextDecoder();
    for await (const part of child[name]) heard[name] += decoder.decode(part, { stream: true });
  };
  const over = Promise.all([read("stdout"), read("stderr"), child.exited]).then(([, , code]) => (heard.exitCode = code));
  return { heard, over };
}

describe.concurrent("kirokiu queue", () => {
  test("shows who runs and who waits, in words and as JSON", async () => {
    await using world = await World.open();
    await world.readyService();
    world.spawn([...kirokiu, "run", "first", "--alone", "--by", "me", "--", ...child("stay", "first")]);
    await until("the first", () => world.children().first);
    world.spawn(run("second", ...child("stay", "never")));
    await until("the second", () => world.rows().length === 2);
    const { exitCode, stdout } = await world.kirokiu("queue");
    expect(exitCode).toBe(0);
    const [first, second, ...others] = stdout.trimEnd().split("\n");
    expect(first).toMatch(/^run 1 "first" of .* \(--alone\) runs since \d\d:\d\d, for less than a minute: about 10 min left\. Asked by me, in .+$/);
    expect(second).toMatch(/^run 2 "second" of .* waits at place 1: run 1 has the computer for itself\. Expected start: about /);
    expect(others).toEqual([]);
    const json = JSON.parse((await world.kirokiu("queue", "--json")).stdout);
    expect(json).toMatchObject({
      running: [{ id: 1, requester: "me", kind: "alone", hold: false }],
      waiting: [{ id: 2, place: 1, reasons: [{ type: "alone-runs" }] }],
    });
  }, 60_000);

  test("shows who has a place in the older queue, and that it is another one than here", async () => {
    await using world = await World.open();
    const queue = world.bridge(1);
    const theirs = world.older(queue, "theirs");
    await theirs.hears("granted");
    const service = await world.readyService();
    await until("their place", async () => (await service.queue()).older!.holders.length === 1);
    const { stdout } = await world.kirokiu("queue");
    const [first, second, ...others] = stdout.trimEnd().split("\n");
    expect(first).toBe("theirs, at place 1 of the older queue for less than a minute");
    expect(second).toStartWith(`The service looks for the older queue in ${queue.folder}, but from here it is in `);
    expect(others).toEqual([]);
    const { older } = JSON.parse((await world.kirokiu("queue", "--json")).stdout);
    expect(older).toMatchObject({ folder: queue.folder, places: 1, holders: [{ place: 1, label: "theirs" }], troubles: [second] });
  }, 60_000);

  test("if the service can't be asked it says so and fails, and never shows an empty queue", async () => {
    await using world = await World.open();
    const { port } = JSON.parse(readFileSync(join(world.home, "config.json"), "utf8"));
    using _ = await listener(port);
    for (const words of [["queue"], ["queue", "--json"]]) {
      const { exitCode, stdout, stderr } = await world.kirokiu(...words);
      expect({ exitCode, stdout }).toEqual({ exitCode: 69, stdout: "" });
      expect(stderr).toContain("The kirokiu service can't be reached.");
    }
  }, 60_000);

  test("without a service it starts one, which knows the runs that still live", async () => {
    await using world = await World.open();
    expect((await world.kirokiu("queue")).stdout).toContain("\nNothing runs, and nothing waits.\n");
    const { pid } = await world.found();
    const hold = world.spawn([...kirokiu, "hold", "x"], { KIROKIU_RUN: undefined });
    await until("the hold", () => world.rows().length === 1);
    process.kill(pid, "SIGKILL");
    // At once, so that it may be the first that misses the service.
    expect((await world.kirokiu("queue")).stdout).toContain('run 1 "x" of ');
    hold.stdin.end();
  }, 60_000);
});

describe.concurrent("kirokiu wait", () => {
  test("ends with the exit code of the run, exactly, while it runs and long after", async () => {
    await using world = await World.open();
    await world.readyService();
    const code = onWindows ? 256 : 9;
    const going = world.spawn(run("x", ...child("lines", "1")));
    await until("the run", () => world.children().lines);
    const waits = outcome(world.spawn([...kirokiu, "wait", "1"]));
    await Bun.sleep(700);
    go(world);
    expect(await waits).toEqual({ exitCode: 9, stdout: "", stderr: "" });
    expect(await going.exited).toBe(9);
    await world.kirokiu("run", "x", "--", ...shell(`exit ${code}`));
    // Bun shows only 8 bits of it, so another shell looks.
    const words = `${kirokiu.map((word) => `"${word}"`).join(" ")} wait 2`;
    const looks = onWindows ? ["cmd", "/d", "/v:on", "/s", "/c", `"${words} & echo !errorlevel!"`] : ["sh", "-c", `${words}; echo $?`];
    expect(Number((await outcome(world.spawn(looks, {}, undefined, true))).stdout)).toBe(code);
  }, 60_000);

  test("a run that is lost, or gave up waiting, or never was has a code that isn't 0, and it says what happened", async () => {
    await using world = await World.open();
    await world.readyService();
    const first = world.spawn([...kirokiu, "run", "first", "--alone", "--", ...child("stay", "first")]);
    await until("the first", () => world.children().first);
    const second = world.spawn([...kirokiu, "hold", "second"]);
    await until("the second", () => world.rows().length === 2);
    const waits = [1, 2].map((id) => outcome(world.spawn([...kirokiu, "wait", String(id)])));
    second.stdin.end();
    expect(await waits[1]!).toEqual({ exitCode: 75, stdout: "", stderr: "kirokiu: run 2 gave up waiting, and never started\n" });
    first.kill("SIGKILL");
    const lost = await waits[0]!;
    expect(lost.exitCode).toBe(75);
    expect(lost.stderr).toMatch(/^kirokiu: run 1 was ended by force after .*, and nobody knows its result\n$/);
    for (const command of ["wait", "tail"]) {
      const none = await world.kirokiu(command, "3");
      expect({ ...none, stderr: none.stderr.split(".")[0] }).toEqual({ exitCode: 66, stdout: "", stderr: "There is no run 3" });
    }
  }, 60_000);

  test("only a run that passed is a success", () => {
    expect(codeOf({ state: "passed", exitCode: 0 })).toBe(0);
    expect(codeOf({ state: "passed", exitCode: null })).toBe(0);
    expect(codeOf({ state: "failed", exitCode: 300 })).toBe(300);
    expect(codeOf({ state: "stopped", exitCode: 130 })).toBe(130);
    for (const state of ["failed", "stopped", "lost"] as const) {
      for (const exitCode of [0, null]) expect(codeOf({ state, exitCode })).toBe(75);
    }
  });

  test("if the service can't be asked it fails", async () => {
    await using world = await World.open({ port: "none" });
    for (const command of ["wait", "tail"]) expect((await world.kirokiu(command, "1")).exitCode).toBe(69);
  }, 60_000);
});

describe.concurrent("kirokiu tail", () => {
  test("shows the last 50 lines, or all, and then what comes, until the run ends", async () => {
    await using world = await World.open();
    await world.readyService();
    world.spawn(run("x", ...child("lines", "120")));
    // Not only until they are printed: a busy runner may not have them in the log yet, and for `tail` they come later.
    const log = runLogFile(world.home, 1);
    await until("the lines in the log", () => existsSync(log) && readFileSync(log, "utf8").endsWith("line 120\n"));
    const [some, all] = [listen(world.spawn([...kirokiu, "tail", "1"])), listen(world.spawn([...kirokiu, "tail", "--all", "1"]))];
    const lines = (from: number) => Array.from({ length: 121 - from }, (_, i) => `line ${from + i}\n`).join("");
    await until("both", () => [some, all].every(({ heard }) => heard.stdout.endsWith("line 120\n")));
    await Bun.sleep(500);
    expect(some.heard).toEqual({ stdout: lines(71), stderr: "", exitCode: null });
    expect(all.heard.stdout).toBe(lines(1));
    go(world);
    await Promise.all([some.over, all.over]);
    expect(some.heard.stdout).toBe(`${lines(71)}the end`);
    expect(all.heard.stdout).toBe(`${lines(1)}the end`);
    // On a line of its own, and the result isn't the one of `tail`.
    expect(some.heard.stderr).toMatch(/^\nkirokiu: run 1 failed after less than a minute, with exit code 9\n$/);
    expect(some.heard.exitCode).toBe(0);
  }, 60_000);

  test("ends as soon as nobody reads it any more", async () => {
    await using world = await World.open();
    await world.readyService();
    world.spawn(run("x", ...child("lines", "3")));
    await until("the lines", () => world.children().lines);
    const tail = world.spawn([...kirokiu, "tail", "1"]);
    const reader = tail.stdout.getReader();
    await reader.read();
    await reader.cancel();
    go(world);
    expect(await tail.exited).toBe(0);
    // Otherwise it would have said how the run ended.
    expect(await new Response(tail.stderr).text()).toBe("");
  }, 60_000);

  test("a run that waits is told once, and followed from its first line once it starts", async () => {
    await using world = await World.open();
    await world.readyService();
    const first = world.spawn([...kirokiu, "hold", "first", "--alone"]);
    await until("the first", () => world.rows()[0]?.state === "running");
    world.spawn(run("second", ...child("lines", "60")));
    await until("the second", () => world.rows().length === 2);
    const tail = listen(world.spawn([...kirokiu, "tail", "2"]));
    await until("its word", () => tail.heard.stderr !== "");
    await Bun.sleep(1_100);
    expect(tail.heard.stderr).toMatch(/^kirokiu: run 2 waits at place 1: .*\n$/);
    first.stdin.end();
    go(world);
    expect(await tail.over).toBe(0);
    expect(tail.heard.stdout).toStartWith("line 1\n");
    expect(tail.heard.stdout).toEndWith("line 60\nthe end");
  }, 60_000);

  test("bytes that are no text come as they are, and a line that is far too long is cut and says so", async () => {
    await using world = await World.open();
    await world.readyService();
    await world.kirokiu("run", "x", "--", ...child("bytes"));
    const tail = world.spawn([...kirokiu, "tail", "1"]);
    const output = Buffer.from(await new Response(tail.stdout).bytes());
    expect(output.equals(readFileSync(runLogFile(world.home, 1)))).toBe(true);
    expect(await tail.exited).toBe(0);

    writeFileSync(runLogFile(world.home, 1), "x".repeat(400 * 1024));
    const long = await world.kirokiu("tail", "1");
    expect(long.stdout).toBe("x".repeat(256 * 1024));
    expect(long.stderr).toContain("With --all everything is\n");
    expect((await world.kirokiu("tail", "1", "--all")).stdout.length).toBe(400 * 1024);
  }, 60_000);

  test("a hold, a run that never started and a log that was deleted say why there is nothing to see", async () => {
    await using world = await World.open();
    await world.readyService();
    expect((await world.kirokiu("run", "x", "--", ...shell("echo out"))).exitCode).toBe(0);
    const hold = world.spawn([...kirokiu, "hold", "second", "--alone"]);
    await until("the hold", () => world.rows()[1]?.state === "running");
    const waiting = world.spawn(run("third", ...child("stay", "never")));
    await until("the third", () => world.rows().length === 3);
    waiting.kill("SIGKILL");
    await until("its end", () => world.rows()[2]!.state === "lost");

    const held = await world.kirokiu("tail", "2");
    expect(held).toMatchObject({ exitCode: 1, stdout: "" });
    expect(held.stderr).toContain("run 2 is a hold");
    expect(await world.kirokiu("tail", "3")).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "kirokiu: run 3 was ended by force while it waited, and never started\n",
    });
    expect(line((await world.kirokiu("tail", "1")).stdout)).toBe("out\n");
    rmSync(runLogFile(world.home, 1));
    const deleted = await world.kirokiu("tail", "1");
    expect(deleted).toMatchObject({ exitCode: 1, stdout: "" });
    expect(deleted.stderr).toMatch(/^kirokiu: run 1 passed .*\nkirokiu: its output isn't there any more\./);
    hold.stdin.end();
  }, 60_000);
});

test("tail and wait live through a restart of the service, and a run that ends meanwhile", async () => {
  await using world = await World.open();
  const { pid } = await world.readyService();
  world.spawn(run("x", ...child("lines", "1")));
  await until("the run", () => world.children().lines);
  const tail = listen(world.spawn([...kirokiu, "tail", "1"]));
  const wait = listen(world.spawn([...kirokiu, "wait", "1"]));
  await until("the tail", () => tail.heard.stdout !== "");
  await Bun.sleep(1_000);
  process.kill(pid, "SIGKILL");
  go(world);
  expect(await tail.over).toBe(0);
  expect(tail.heard.stdout).toBe("line 1\nthe end");
  expect(await wait.over).toBe(9);
  expect(wait.heard).toMatchObject({ stdout: "", stderr: "" });
}, 60_000);
