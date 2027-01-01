// `kirokiu run` with real processes. Each test has its own home folder and service.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startOf } from "../../src/platform/process.ts";
import { runLogFile } from "../../src/service/files.ts";
import { kirokiu, listener, outcome, until, World } from "../service/world.ts";

const onWindows = process.platform === "win32";
const child = (...words: string[]) => [process.execPath, join(import.meta.dir, "child.ts"), ...words];
const shell = (line: string) => (onWindows ? ["cmd", "/d", "/c", line] : ["sh", "-c", line]);
const log = (world: World, id = 1) => readFileSync(runLogFile(world.home, id));
const states = (world: World) => world.rows().map(({ state, exitCode }) => [state, exitCode]);
const hasService = (world: World) => existsSync(join(world.home, "service.log"));

describe.concurrent("kirokiu run", () => {
  test("ends with the command's exit code, exactly, and tells it to the service", async () => {
    await using world = await World.open();
    await world.readyService();
    const codes = onWindows ? [0, 1, 7, 255, 256, 300, 0xc0000005] : [0, 1, 7, 255];
    for (const code of codes) {
      // Bun shows only 8 bits, so another shell looks at it.
      const line = `${kirokiu.map((word) => `"${word}"`).join(" ")} run codes -- cmd /d /c exit ${code | 0}`;
      const looks = onWindows
        ? ["cmd", "/d", "/v:on", "/s", "/c", `"${line} & echo !errorlevel!"`]
        : [...kirokiu, "run", "codes", "--", ...shell(`exit ${code}`)];
      const { stdout, exitCode } = await outcome(world.spawn(looks, {}, undefined, true));
      expect(onWindows ? Number(stdout) >>> 0 : exitCode).toBe(code);
    }
    expect(states(world)).toEqual(codes.map((code) => [code === 0 ? "passed" : "failed", code]));
  }, 60_000);

  test.if(!onWindows)("a command that a signal ended has the code that shells give it", async () => {
    await using world = await World.open();
    await world.readyService();
    expect((await world.kirokiu("run", "x", "--", "sh", "-c", "kill -9 $$")).exitCode).toBe(137);
    expect(states(world)).toEqual([["failed", 137]]);
  }, 60_000);

  test("the command gets the caller's folder, arguments, input and environment, and only the mark and the home on top", async () => {
    await using world = await World.open();
    await world.readyService();
    const folder = join(world.home, "a folder");
    mkdirSync(folder);
    const show = async (command: string[]) => {
      const spawned = world.spawn(command, { SOMETHING: "señal = 1", EMPTY: "" }, folder);
      spawned.stdin.write("first\r\nlast, without an end");
      spawned.stdin.end();
      return JSON.parse((await outcome(spawned)).stdout);
    };
    const command = child("show", "a b", "", '"', "--", "--help");
    const direct = await show(command);
    const through = await show([...kirokiu, "run", "x", "--", ...command]);
    expect(through).toEqual({ ...direct, env: { ...direct.env, KIROKIU_RUN: "1", KIROKIU_HOME: world.home } });
  }, 60_000);

  test("what it prints arrives byte for byte, each output apart, and both are in the log", async () => {
    await using world = await World.open();
    await world.readyService();
    const run = world.spawn([...kirokiu, "run", "x", "--", ...child("bytes")]);
    const [output, error] = await Promise.all([run.stdout, run.stderr].map((stream) => new Response(stream).bytes()));
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const others = Uint8Array.from([0xff, 0xfe, 0x00, 0x0a, 0x0d]);
    expect(output).toEqual(all);
    expect(error).toEqual(others);
    const kept = log(world);
    expect(kept.length).toBe(all.length + others.length);
    expect(kept.includes(all) && kept.includes(others)).toBe(true);
    if (!onWindows) expect(statSync(runLogFile(world.home, 1)).mode & 0o777).toBe(0o600);
  }, 60_000);

  test("much output arrives whole and quickly, and the log is cut at 50 MB with a line that says so", async () => {
    await using world = await World.open();
    await world.readyService();
    const hash = async (command: string[]) => {
      const run = world.spawn(command);
      const hasher = new Bun.CryptoHasher("sha256");
      const beganAt = performance.now();
      for await (const chunk of run.stdout) hasher.update(chunk);
      return { hash: hasher.digest("hex"), ms: performance.now() - beganAt };
    };
    const direct = await hash(child("much", "64"));
    const through = await hash([...kirokiu, "run", "x", "--", ...child("much", "64")]);
    expect(through.hash).toBe(direct.hash);
    expect(through.ms).toBeLessThan(10 * direct.ms + 5_000);
    const kept = log(world);
    const cut = "\n[kirokiu: the log is cut here, at 50 MB. The run went on.]\n";
    expect(kept.length).toBe(50 * 1024 * 1024 + cut.length);
    expect(kept.subarray(-cut.length).toString()).toBe(cut);
  }, 60_000);

  test("a slow reader makes the command wait, and not the memory grow", async () => {
    await using world = await World.open();
    await world.readyService();
    // Two processes with nothing of ours between them: Bun reads from its children even if nobody asks for it.
    const [from, to] = [[...kirokiu, "run", "x", "--", ...child("much", "64")], child("sip")].map((words) =>
      words.map((word) => `"${word}"`).join(" "),
    );
    const line = `${from} | ${to}`;
    const pipeline = onWindows ? ["cmd", "/d", "/s", "/c", `"${line}"`] : ["sh", "-c", line];
    const count = outcome(world.spawn(pipeline, {}, undefined, true));
    await until("the start", () => existsSync(runLogFile(world.home, 1)) && log(world).length > 0);
    const file = join(world.home, "written");
    const written = () => (existsSync(file) ? Number(readFileSync(file, "utf8")) : 0);
    let last = -1;
    await until("the command to wait", async () => {
      const now = written();
      const isStill = now === last;
      last = now;
      await Bun.sleep(700);
      return isStill;
    });
    expect(written()).toBeLessThan(10);
    writeFileSync(join(world.home, "go"), "");
    expect((await count).stdout).toBe(String(64 * 1024 * 1024));
    expect(states(world)).toEqual([["passed", 0]]);
  }, 60_000);

  test("if nobody reads the output any more, the command ends as in a pipeline", async () => {
    await using world = await World.open();
    await world.readyService();
    const run = world.spawn([...kirokiu, "run", "x", "--", ...(onWindows ? child("much", "4000") : ["yes"])]);
    const reader = run.stdout.getReader();
    await reader.read();
    await reader.cancel();
    const exitCode = await run.exited;
    if (onWindows) expect(exitCode).not.toBe(0);
    else expect(exitCode).toBe(141);
    expect(states(world)).toEqual([["failed", exitCode]]);
  }, 60_000);

  test("a log that can't be written is told once, and the run goes on", async () => {
    await using world = await World.open();
    await world.readyService();
    mkdirSync(runLogFile(world.home, 1));
    const { exitCode, stdout, stderr } = await world.kirokiu("run", "x", "--", ...shell("echo one && echo two"));
    expect({ exitCode, lines: stdout.split(/\r?\n/).map((line) => line.trim()) }).toEqual({ exitCode: 0, lines: ["one", "two", ""] });
    expect(stderr).toMatch(/^kirokiu: the log of run 1 can't be written, and the run goes on: .*\n$/);
  }, 60_000);

  test("one that starts at once says nothing, and one that waits says its place once", async () => {
    await using world = await World.open();
    await world.readyService();
    const first = world.spawn([...kirokiu, "run", "first", "--alone", "--", ...child("stay", "first")]);
    await until("the first", () => world.children().first);
    const second = outcome(world.spawn([...kirokiu, "run", "second", "--", ...shell("echo done")]));
    await until("the second to wait", () => world.rows().length === 2);
    await Bun.sleep(700);
    first.kill("SIGKILL");
    const { exitCode, stdout, stderr } = await second;
    expect({ exitCode, stdout: stdout.trim() }).toEqual({ exitCode: 0, stdout: "done" });
    expect(stderr).toMatch(
      /^kirokiu: run 2 waits at place 1: run 1 has the computer for itself\. Expected start: about \d\d:\d\d, in 10 min\n$/,
    );
  }, 60_000);

  test("what was asked for reaches the service: flags, work, who asks, project, branch and commit", async () => {
    await using world = await World.open();
    await world.readyService();
    const repo = join(world.home, "copy");
    mkdirSync(join(repo, ".git/refs/heads/topic"), { recursive: true });
    mkdirSync(join(repo, "deep"));
    const commit = "0123456789abcdef0123456789abcdef01234567";
    writeFileSync(join(repo, ".git/HEAD"), "ref: refs/heads/topic/one\n");
    writeFileSync(join(repo, ".git/refs/heads/topic/one"), `${commit}\n`);
    writeFileSync(join(repo, ".git/config"), '[remote "origin"]\n\turl = git@example.com:somebody/a-game.git\n');
    const words = ["run", "slow tests", "--long", "--work", "2.5", "--by", "me", "--", ...shell("exit 0")];
    const folder = join(repo, "deep");
    expect(await world.spawn([...kirokiu, ...words], {}, folder).exited).toBe(0);
    expect(world.rows()).toMatchObject([
      { name: "slow tests", kind: "long", work: 2.5, requester: "me", project: "a-game", branch: "topic/one", commitHash: commit, folder },
    ]);
    expect(JSON.parse(world.rows()[0]!.command)).toEqual(shell("exit 0"));
  }, 60_000);

  test("a command that doesn't exist or can't be started ends with 127 or 126, and never asks for a turn", async () => {
    await using world = await World.open();
    const plain = join(world.home, "plain.txt");
    writeFileSync(plain, "nothing\n");
    const missing = await world.kirokiu("run", "x", "--", "no-such-program", "a");
    expect({ ...missing, stderr: missing.stderr.split("\n")[0] }).toEqual({
      exitCode: 127,
      stdout: "",
      stderr: 'kirokiu: There is no program "no-such-program" in PATH. Nothing was run.',
    });
    expect((await world.kirokiu("run", "x", "--", "cd here && ls")).stderr).toContain("For a line of the shell:");
    const unable = await world.kirokiu("run", "x", "--", plain);
    expect(unable.exitCode).toBe(126);
    expect(unable.stderr).toContain(plain);
    expect(hasService(world)).toBe(false);
  }, 60_000);

  test("if no service can be started it says why, ends with 69, and the command never starts", async () => {
    await using world = await World.open();
    const { port } = JSON.parse(readFileSync(join(world.home, "config.json"), "utf8"));
    using _ = await listener(port);
    const { exitCode, stdout, stderr } = await world.kirokiu("run", "x", "--", ...child("stay", "never"));
    expect({ exitCode, stdout }).toEqual({ exitCode: 69, stdout: "" });
    expect(stderr).toContain(`Another program uses port ${port}`);
    expect(world.children()).toEqual({});
  }, 60_000);

  test("a run inside another one doesn't wait for it, and its output is in the log of the outer one", async () => {
    await using world = await World.open();
    await world.readyService();
    const inner = [...kirokiu, "run", "inner", "--alone", "--", ...shell("echo inside && exit 3")];
    const { exitCode, stdout, stderr } = await world.kirokiu("run", "outer", "--alone", "--", ...inner);
    expect({ exitCode, stdout: stdout.trim(), stderr }).toEqual({ exitCode: 3, stdout: "inside", stderr: "" });
    expect(log(world).toString().trim()).toBe("inside");
    expect(world.rows().map(({ name }) => name)).toEqual(["outer"]);
  }, 60_000);

  test("with KIROKIU_RUN or CI set it starts at once, without a service, a log or a word, and CI=false means not set", async () => {
    await using world = await World.open();
    for (const env of [{ KIROKIU_RUN: "12345" }, { CI: "true" }]) {
      const run = world.spawn([...kirokiu, "run", "x", "--", ...child("show")], env);
      run.stdin.end();
      const { exitCode, stdout, stderr } = await outcome(run);
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(JSON.parse(stdout).env).toMatchObject(env);
      expect("KIROKIU_RUN" in JSON.parse(stdout).env).toBe("KIROKIU_RUN" in env);
    }
    expect(hasService(world)).toBe(false);
    await world.readyService();
    expect(await world.spawn([...kirokiu, "run", "x", "--", ...shell("exit 0")], { CI: "false" }).exited).toBe(0);
    expect(world.rows()).toHaveLength(1);
  }, 60_000);

  test("the service is killed in the middle of a run: the command goes on, and the next service, which outlives the run, knows its end", async () => {
    await using world = await World.open();
    const { pid } = await world.readyService();
    const line = onWindows ? "echo one& ping -n 4 127.0.0.1 >nul& echo two& exit 9" : "echo one; sleep 3; echo two; exit 9";
    const run = outcome(world.spawn([...kirokiu, "run", "x", "--", ...shell(line)]));
    await until("the start", () => existsSync(runLogFile(world.home, 1)) && log(world).length > 0);
    process.kill(pid, "SIGKILL");
    const { exitCode, stdout } = await run;
    expect({ exitCode, lines: stdout.split(/\r?\n/) }).toEqual({ exitCode: 9, lines: ["one", "two", ""] });
    // On Windows it was started out of the job that ended with the runner.
    const next = await world.found(pid);
    await Bun.sleep(300);
    expect(startOf(next.pid)).not.toBeNull();
    expect(states(world)).toEqual([["failed", 9]]);
  }, 60_000);

  test.if(onWindows)("a .cmd file is found as in a shell, and gets its arguments untouched", async () => {
    await using world = await World.open();
    const folder = join(world.home, "100% & more");
    mkdirSync(folder);
    writeFileSync(join(folder, "tool"), "#!/bin/sh\n");
    writeFileSync(join(folder, "tool.cmd"), `@"${process.execPath}" "${join(import.meta.dir, "child.ts")}" show %*\r\n`);
    const words = ["a b", "", 'say "hi there" & x', "a\\", "\\\\b\\", "%PATH% 100%", "^ | < > !PATH!", "ñ 日本", "*"];
    const run = (...args: string[]) => {
      const spawned = world.spawn([...kirokiu, "run", "x", "--", "tool", ...args], { CI: "1", PATH: `${folder};${process.env.PATH}` });
      spawned.stdin.end();
      return outcome(spawned);
    };
    expect(JSON.parse((await run(...words)).stdout).args).toEqual(words);
    const { exitCode, stderr } = await run("two\nlines");
    expect(exitCode).toBe(126);
    expect(stderr).toContain("more than one line");
  }, 60_000);

  test.if(!onWindows)("a script without a first line is read by sh, as everywhere", async () => {
    await using world = await World.open();
    const script = join(world.home, "script");
    writeFileSync(script, "echo from sh $1\n", { mode: 0o755 });
    const { stdout } = await outcome(world.spawn([...kirokiu, "run", "x", "--", script, "one"], { CI: "1" }));
    expect(stdout).toBe("from sh one\n");
  }, 60_000);

  test.if(!onWindows)("the command can open its outputs again by name, and with 2>&1 both stay in order", async () => {
    await using world = await World.open();
    await world.readyService();
    const line = "for i in 1 2 3 4 5 6 7 8 9; do echo out $i > /dev/stdout; echo error $i > /dev/stderr; done";
    const run = world.spawn(["sh", "-c", 'exec "$@" 2>&1', "sh", ...kirokiu, "run", "x", "--", "sh", "-c", line]);
    const expected = Array.from({ length: 9 }, (_, i) => `out ${i + 1}\nerror ${i + 1}\n`).join("");
    expect((await outcome(run)).stdout).toBe(expected);
    expect(log(world).toString()).toBe(expected);
  }, 60_000);

  test.if(!onWindows)("something that got away with the output open doesn't hold up the end", async () => {
    await using world = await World.open();
    await world.readyService();
    const { exitCode } = await world.kirokiu("run", "x", "--", ...child("escape"));
    expect(exitCode).toBe(0);
    expect(startOf(world.children().escaped!.pid)).not.toBeNull();
  }, 20_000);
});
