// The service with real processes. Each test has its own home folder and port, so they run at the same time.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { version } from "../../package.json";
import { lives, startOf, thisProcess } from "../../src/platform/process.ts";
import { findOrStartService, findService, Service } from "../../src/service/client.ts";
import { Store } from "../../src/service/database.ts";
import { databaseFile, readLiveService, writeServiceInfo } from "../../src/service/files.ts";
import type { Hello } from "../../src/service/protocol.ts";
import { Turn } from "../../src/service/turn.ts";
import { answerTo, isNewer, readInstallation } from "../../src/service/version.ts";
import { request } from "./request.ts";
import { listener, outcome, until, World } from "./world.ts";

const script = join(import.meta.dir, "fast.ts");
const root = join(import.meta.dir, "../..");
const count = (text: string, what: string) => text.split(what).length - 1;

/** The end comes without a warning, as when a person or the system ends it by force. */
function kill(pid: number): void {
  process.kill(pid, "SIGKILL");
}

describe.concurrent("the service", () => {
  test("ten commands at once start one service, and all use it", async () => {
    await using world = await World.open();
    const runners = Array.from({ length: 10 }, (_, i) => world.runner([`run ${i}`]));
    const services = await Promise.all(runners.map((runner) => runner.hears("connected")));
    const { pid } = (await world.found())!;
    expect(new Set(services)).toEqual(new Set([pid]));
    expect(count(await world.log(), "Started")).toBe(1);
    await until("ten runs", () => world.rows().length === 10);
  }, 60_000);

  test("killed while two runs go on, the next one frees and forgets neither, and the one that waits waits on", async () => {
    await using world = await World.open();
    const [a, b] = [world.runner(["a"]), world.runner(["b"])];
    const ids = [await a.hears("granted"), await b.hears("granted")];
    const waiting = world.runner(["waiting", "alone"]);
    const waitingId = await waiting.hears("waiting");
    const before = world.rows();

    const { pid } = await world.found();
    const from = [a, b, waiting].map(({ heard }) => heard.length);
    kill(pid);
    const next = await world.found(pid);
    for (const [i, runner] of [a, b, waiting].entries()) expect(await runner.hears("connected", from[i])).toBe(next.pid);

    await until("the beginning to be over", async () => !(await next.status()).beginning);
    const queue = await next.queue();
    expect(queue.running.map(({ id }) => id).sort()).toEqual(ids.sort());
    expect(queue.waiting.map(({ id }) => id)).toEqual([waitingId]);
    expect(world.rows().map(({ id, startedAt, key }) => [id, startedAt, key])).toEqual(
      before.map(({ id, startedAt, key }) => [id, startedAt, key]),
    );

    expect(await a.end(0)).toBe(true);
    expect(await b.end(3)).toBe(true);
    expect(await waiting.hears("granted")).toBe(waitingId);
    expect(Object.fromEntries(world.rows().map(({ name, state, exitCode }) => [name, [state, exitCode]]))).toEqual({
      a: ["passed", 0],
      b: ["failed", 3],
      waiting: ["running", null],
    });
    for (const runner of [a, b]) expect(runner.heard.filter(({ granted }) => granted)).toHaveLength(1);
  }, 60_000);

  test("a runner that is killed while the service is away loses its turn, and the others keep theirs", async () => {
    await using world = await World.open();
    const [a, b] = [world.runner(["a"]), world.runner(["b"])];
    await a.hears("granted");
    await b.hears("granted");
    const { pid } = await world.found();
    kill(b.process.pid);
    kill(pid);
    await b.process.exited;
    await world.found(pid);
    const states = () => Object.fromEntries(world.rows().map(({ name, state }) => [name, state]));
    await until("the lost run", () => states().b === "lost");
    expect(states()).toEqual({ a: "running", b: "lost" });
  }, 60_000);

  test("a runner that is killed frees its turn for the next one", async () => {
    await using world = await World.open();
    const first = world.runner(["first", "alone"]);
    await first.hears("granted");
    const second = world.runner(["second", "alone"]);
    await second.hears("waiting");
    kill(first.process.pid);
    await second.hears("granted");
    expect(world.rows().map(({ state }) => state)).toEqual(["lost", "running"]);
  }, 60_000);

  test("a process id that now belongs to another program doesn't keep a turn", async () => {
    await using world = await World.open();
    const store = new Store(databaseFile(world.home));
    // Both have the id of this process, which lives. Only one of them started when it did.
    for (const [key, started] of [["another", "once"], ["this", thisProcess().started]] as const) {
      const expected = { processors: 1, memoryGiB: 1, ms: 1_000 };
      store.add({ id: null, key, request: request(), process: { pid: process.pid, started }, askedAt: 1, startedAt: 1, expected });
    }
    store.close();
    await world.service();
    expect(world.rows().map(({ key, state }) => [key, state])).toEqual([
      ["another", "lost"],
      ["this", "running"],
    ]);
  }, 60_000);

  test("an end that comes while the service is away is told to the next one", async () => {
    await using world = await World.open();
    const turn = new Turn(request(), { home: world.home, script });
    await turn.granted;
    const { pid } = await world.found();
    kill(pid);
    await until("its end", () => startOf(pid) === null);
    expect(await turn.end({ result: "failed", exitCode: 7 })).toBe(true);
    expect(await turn.end({ result: "passed", exitCode: 0 })).toBe(true);
    expect(world.rows()).toMatchObject([{ state: "failed", exitCode: 7 }]);
  }, 60_000);

  test("one that gives up while it waits gets no turn, and is written down as stopped", async () => {
    await using world = await World.open();
    const first = new Turn(request({ kind: "alone" }), { home: world.home, script });
    await first.granted;
    const waits = Promise.withResolvers<void>();
    const second = new Turn(request(), { home: world.home, script, onWaiting: () => waits.resolve() });
    await waits.promise;
    expect(await second.end({ result: "stopped", exitCode: null })).toBe(true);
    expect(second.granted).rejects.toThrow("gave up");
    await first.end({ result: "passed", exitCode: 0 });
    expect(world.rows().map(({ state }) => state)).toEqual(["passed", "stopped"]);
  }, 60_000);

  test("one that gives up just while it connects leaves nothing behind", async () => {
    await using world = await World.open();
    const service = await world.service();
    const { connect } = Service.prototype;
    let turn: Turn | undefined;
    Service.prototype.connect = function () {
      const socket = connect.call(this);
      if (this.pid === service.pid) void turn!.end({ result: "stopped", exitCode: null });
      return socket;
    };
    try {
      turn = new Turn(request(), { home: world.home, script });
      expect(turn.granted).rejects.toThrow("gave up");
      // Long enough for the connection that was on its way.
      await Bun.sleep(1_000);
      expect(await service.status()).toMatchObject({ running: 0, waiting: 0 });
    } finally {
      Service.prototype.connect = connect;
    }
  }, 60_000);

  test("a name or a command that is far too long is cut, and the run gets its turn", async () => {
    await using world = await World.open();
    const long = "\u0001".repeat(500_000);
    const command = [long, ...Array.from({ length: 100_000 }, () => "")];
    const texts = { name: long, project: long, folder: long, branch: long, commit: long, requester: long };
    const turn = new Turn(request({ ...texts, command }), { home: world.home, script });
    await turn.granted;
    expect(world.rows()[0]!.name).toBe(`${long.slice(0, 4_000)}…`);
    expect(await turn.end({ result: "passed", exitCode: 0 })).toBe(true);
  }, 60_000);

  test("a second service ends by itself, even if the settings name another port by now", async () => {
    await using world = await World.open();
    const { pid } = await world.service();
    using other = await listener();
    writeFileSync(join(world.home, "config.json"), JSON.stringify({ port: other.port }));
    const second = world.spawn([process.execPath, script, world.home]);
    expect((await outcome(second)).exitCode).toBe(0);
    expect((await world.found()).pid).toBe(pid);
    expect(count(await world.log(), "Started")).toBe(1);
  }, 60_000);

  test("if another program has the port, a command says so and fails", async () => {
    await using world = await World.open();
    const { port } = JSON.parse(readFileSync(join(world.home, "config.json"), "utf8"));
    using _ = await listener(port);
    const { exitCode, error } = await world.runner().fails();
    expect(exitCode).toBe(69);
    expect(error).toContain(`Another program uses port ${port}`);
    expect(error).toContain("config.json");
  }, 60_000);

  test("a service.json that was left behind fools nobody, and its port is never sent the token", async () => {
    await using world = await World.open();
    using stranger = await listener();
    writeServiceInfo(world.home, { pid: process.pid, started: "once", port: stranger.port, version, token: "secret" });
    expect(findService(world.home)).toBeNull();
    expect(await world.runner().hears("connected")).not.toBe(process.pid);
    expect(stranger.heard).toEqual([]);
  }, 60_000);

  test("the token isn't sent to a proxy", async () => {
    await using world = await World.open();
    using proxy = await listener();
    const url = `http://127.0.0.1:${proxy.port}`;
    await world.runner([], { env: { HTTP_PROXY: url, http_proxy: url, ALL_PROXY: url } }).hears("connected");
    expect(proxy.heard).toEqual([]);
  }, 60_000);

  test("who reads the output of a command isn't kept waiting by the service that it started", async () => {
    await using world = await World.open();
    const runner = [process.execPath, join(import.meta.dir, "runner.ts")];
    // The shell gives one more handle than the usual ones.
    const inShell = ["sh", "-c", 'exec 3>&1; exec "$0" "$@"', ...runner];
    const child = world.spawn(process.platform === "win32" ? runner : inShell);
    const output = outcome(child);
    const { pid } = await world.found();
    child.stdin.write("end 0\n");
    child.stdin.end();
    const { exitCode, stdout } = await Promise.race([
      output,
      Bun.sleep(15_000).then(() => Promise.reject(new Error("The output never ended"))),
    ]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("ended");
    expect(startOf(pid)).not.toBeNull();
  }, 60_000);

  test("the database of a newer kirokiu stops the start with a clear message, and stays as it is", async () => {
    await using world = await World.open();
    const path = databaseFile(world.home);
    const database = new Database(path);
    database.run("PRAGMA user_version = 99");
    database.close();
    const before = readFileSync(path);
    const { exitCode, error } = await world.runner().fails();
    expect(exitCode).toBe(69);
    expect(error).toContain("made by a newer kirokiu");
    expect(readFileSync(path).equals(before)).toBe(true);
  }, 60_000);

  // Otherwise it would keep the port for ever, and no command could find it.
  test("a service whose folder was deleted ends by itself", async () => {
    await using world = await World.open();
    const { pid } = await world.service();
    const { started } = readLiveService(world.home)!;
    // Windows doesn't let anybody delete what is open. And without config.json a service of the tests ends anyway.
    const names = process.platform === "win32" ? ["service.json"] : readdirSync(world.home).filter((name) => name !== "config.json");
    for (const name of names) rmSync(join(world.home, name), { recursive: true });
    await until("its end", () => !lives({ pid, started }), 10_000);
  }, 60_000);

  test("the service that users get is the real one: it looks at this computer, and grants nothing for 10 seconds", async () => {
    await using world = await World.open();
    const service = await findOrStartService({ home: world.home });
    const turn = new Turn(request(), { home: world.home });
    // On a busy computer the 10 seconds may be over before the run is there. Then its start says the same.
    const status = await until("the run", async () => {
      const status = await service.status();
      return status.waiting + status.running === 1 && status;
    });
    expect(status.pid).toBe(service.pid);
    if (status.waiting === 1) expect(status.beginning).toBe(true);
    else expect(world.rows()[0]!.startedAt! - status.startedAt).toBeGreaterThanOrEqual(10_000);
    expect(await turn.end({ result: "stopped", exitCode: null })).toBe(true);
  }, 60_000);

  test("status tells whether it runs and never starts it, and stop leaves the runs alone", async () => {
    await using world = await World.open();
    expect(await world.kirokiu("service", "status")).toEqual({
      exitCode: 1,
      stdout: "The service isn't running. The next command that needs it starts it.\n",
      stderr: "",
    });
    expect((await world.kirokiu("service", "stop")).exitCode).toBe(0);
    expect(existsSync(join(world.home, "service.json"))).toBe(false);

    const runner = world.runner(["a"]);
    const id = await runner.hears("granted");
    const { pid } = await world.found();
    const status = await world.kirokiu("service", "status");
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain(`version ${version}, process ${pid}`);
    expect(status.stdout).toContain("1 run running, 0 runs waiting");

    const from = runner.heard.length;
    const stop = await world.kirokiu("service", "stop");
    expect(stop).toMatchObject({ exitCode: 0, stderr: "" });
    expect(stop.stdout).toContain("The service has stopped.\n1 run running and 0 runs waiting go on");
    expect(startOf(pid)).toBeNull();
    // The runner goes on, and brings the service back.
    expect(await runner.hears("connected", from)).not.toBe(pid);
    expect(await runner.end()).toBe(true);
    expect(world.rows()).toMatchObject([{ id, state: "passed" }]);
  }, 60_000);

  test("a newer command restarts an older service, an older one doesn't, and no run is lost", async () => {
    await using world = await World.open();
    const [older, newer] = [copyOf(world, "older", version), copyOf(world, "newer", "99.0.0")];
    const first = world.runner(["first", "alone"], { folder: older });
    const second = world.runner(["second"], { folder: older });
    const firstId = await Promise.any([first.hears("granted"), second.hears("granted")]);
    const old = await world.found();
    for (const runner of [first, second]) expect(await runner.hears("connected")).toBe(old.pid);
    expect((await old.status()).version).toBe(version);

    const from = [first, second].map(({ heard }) => heard.length);
    await world.runner(["third"], { folder: newer }).hears("connected");
    const next = await world.found(old.pid);
    expect((await next.status()).version).toBe("99.0.0");
    for (const [i, runner] of [first, second].entries()) expect(await runner.hears("connected", from[i])).toBe(next.pid);
    expect(await world.runner(["fourth"], { folder: older }).hears("connected")).toBe(next.pid);

    const rows = world.rows();
    expect(rows.find(({ id }) => id === firstId)?.state).toBe("running");
    expect(rows.every(({ state }) => state === "running" || state === "waiting")).toBe(true);
    expect(rows).toHaveLength(4);
    expect(count(await world.log(), "Started")).toBe(2);
  }, 60_000);

  test("a service whose files were changed in their place restarts at the next command, even with the same version", async () => {
    await using world = await World.open();
    const copy = copyOf(world, "copy", version);
    const runner = world.runner(["a"], { folder: copy });
    await runner.hears("granted");
    const { pid } = await world.found();
    expect(await world.runner(["b"], { folder: copy }).hears("connected")).toBe(pid);

    writeFileSync(join(copy, "../../src/new.ts"), "// An update.\n");
    const from = runner.heard.length;
    const next = await world.runner(["c"], { folder: copy }).hears("connected");
    expect(next).not.toBe(pid);
    expect(await runner.hears("connected", from)).toBe(next);
    // The runner from before the update doesn't restart it again.
    expect(await world.runner(["d"], { folder: copy }).hears("connected")).toBe(next);
    expect(count(await world.log(), "Started")).toBe(2);
  }, 60_000);

  test.if(process.platform !== "win32")("what a killed run left is ended, but not the service that this run started", async () => {
    await using world = await World.open();
    // Runs get the numbers 1 and 2 here, and the processes of a run 12 are somebody else's.
    const first = world.runner(["first"], { env: { KIROKIU_RUN: "1" } });
    expect(await first.hears("granted")).toBe(1);
    const sleeper = (run: string) =>
      world.spawn([process.execPath, "-e", "await Bun.sleep(40_000)"], { KIROKIU_RUN: run });
    const [left, other] = [sleeper("1"), sleeper("12")];
    const { pid } = await world.found();
    await Bun.sleep(300);
    kill(first.process.pid);
    await left.exited;
    await until("the lost run", () => world.rows()[0]!.state === "lost");
    expect([startOf(other.pid), startOf(pid)].every((started) => started !== null)).toBe(true);
    expect(readLiveService(world.home)?.pid).toBe(pid);
  }, 60_000);

  test("nothing that Bun finds in its home folder runs in it", async () => {
    await using world = await World.open();
    const ran = join(world.home, "ran");
    writeFileSync(join(world.home, "trap.ts"), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "");\n`);
    writeFileSync(join(world.home, "bunfig.toml"), 'preload = ["./trap.ts"]\n');
    await world.service();
    expect(existsSync(ran)).toBe(false);
  }, 60_000);

  test("its working folder is its home, so the folder kirokiu is installed in can be replaced", async () => {
    await using world = await World.open();
    const copy = copyOf(world, "copy", version);
    await world.runner(["a"], { folder: copy }).hears("connected");
    const installed = join(copy, "../..");
    rmSync(installed, { recursive: true });
    expect(existsSync(installed)).toBe(false);
    expect(lives(readLiveService(world.home)!)).toBe(true);
  }, 60_000);
});

/** Another installation, with this version. Returns the folder of its test scripts. */
function copyOf(world: World, name: string, itsVersion: string): string {
  const folder = join(world.home, name);
  mkdirSync(folder);
  for (const part of ["src", "test/service"]) cpSync(join(root, part), join(folder, part), { recursive: true });
  const info = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ ...info, version: itsVersion }));
  return join(folder, "test/service");
}

describe("versions", () => {
  const at = (protocol: number, version: string): Hello => ({ protocol, version });

  test("only a higher protocol or version is newer, so two installations can't restart each other's service for ever", () => {
    const all = [at(1, "0.0.1"), at(1, "0.0.2"), at(1, "0.10.0"), at(2, "0.0.1"), at(2, "0.0.2")];
    for (const [i, one] of all.entries()) {
      for (const [j, other] of all.entries()) expect(isNewer(one, other)).toBe(i > j);
    }
  });

  test("a command that the service no longer understands is told so, and restarts nothing", () => {
    expect(answerTo(at(0, "0.0.1"), at(1, "0.0.1"), () => false)).toBe("too-old");
    expect(answerTo(at(1, "0.0.1"), at(1, "0.0.9"), () => false)).toBe("welcome");
    expect(answerTo(at(1, "0.0.1"), at(1, "0.0.9"), () => true)).toBe("restarting");
  });

  test("an installation is known by what is in its files", async () => {
    await using world = await World.open();
    const folder = join(copyOf(world, "copy", version), "../..");
    const before = readInstallation(folder);
    expect(before).toBeString();
    expect(readInstallation(folder)).toBe(before);
    writeFileSync(join(folder, "src/new.ts"), "");
    const later = readInstallation(folder);
    expect(later).not.toBe(before);
    writeFileSync(join(folder, "SOP.md"), "Other rules.\n");
    expect(readInstallation(folder)).not.toBe(later);
    rmSync(folder, { recursive: true });
    expect(readInstallation(folder)).toBeNull();
  });
});
