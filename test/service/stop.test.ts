// What `service stop` does with a service that answers late, or not at all.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDetached } from "../../src/platform/detached.ts";
import { lives, startOf, thisProcess } from "../../src/platform/process.ts";
import { isServiceOf, NoAnswer, NoService, Service } from "../../src/service/client.ts";
import { readLiveService, writeServiceInfo, type ServiceInfo } from "../../src/service/files.ts";
import { stopService } from "../../src/service/stop.ts";
import { Turn } from "../../src/service/turn.ts";
import { hangFile, hangsFile } from "./hang.ts";
import { request } from "./request.ts";
import { listener, until, World } from "./world.ts";

const script = join(import.meta.dir, "main.ts");
const quick = { patienceMs: 1_500, usualMs: 300 };

async function startIn(world: World): Promise<ServiceInfo> {
  await startDetached({ script, args: [world.home], folder: world.home });
  await world.found();
  return readLiveService(world.home)!;
}

async function hang({ home }: World): Promise<void> {
  writeFileSync(hangFile(home), "");
  await until("the service to hang", () => existsSync(hangsFile(home)));
}

describe.concurrent("service stop", () => {
  test("ends a service that doesn't answer and says how, and the next one takes its runs over", async () => {
    await using world = await World.open();
    const info = await startIn(world);
    const running = world.runner(["running"]);
    const id = await running.hears("granted");
    const waiting = world.runner(["waiting", "alone"]);
    const waitingId = await waiting.hears("waiting");
    const before = world.rows();
    const from = [running, waiting].map(({ heard }) => heard.length);

    await hang(world);
    const status = await world.kirokiu("service", "status");
    expect(status).toMatchObject({ exitCode: 0, stderr: "" });
    expect(status.stdout).toContain(`(process ${info.pid}), but is busy or hangs: no answer for 3 seconds`);

    const said: string[] = [];
    const stopped = await stopService(new Service(info), world.home, (message) => said.push(message), quick);
    expect(stopped).toEqual({ runs: null, forced: expect.stringContaining("no answer for") });
    expect(said).toEqual([expect.stringContaining("Waiting up to 1.5 seconds")]);
    expect(lives(info)).toBe(false);
    rmSync(hangFile(world.home));

    const next = await world.found(info.pid);
    for (const [i, runner] of [running, waiting].entries()) expect(await runner.hears("connected", from[i])).toBe(next.pid);
    const shown = (rows: typeof before) => rows.map(({ id, key, state, startedAt }) => ({ id, key, state, startedAt }));
    expect(shown(world.rows())).toEqual(shown(before));
    expect(await running.end()).toBe(true);
    expect(await waiting.hears("granted")).toBe(waitingId);
    expect(running.heard.filter(({ granted }) => granted)).toMatchObject([{ granted: id }]);
    expect(world.rows().map(({ state }) => state)).toEqual(["passed", "running"]);
  }, 60_000);

  test("waits for a service that answers late, and stops it in the ordinary way", async () => {
    await using world = await World.open();
    const info = await startIn(world);
    await hang(world);
    const said: string[] = [];
    const stopping = stopService(new Service(info), world.home, (message) => said.push(message), { patienceMs: 30_000, usualMs: 300 });
    await until("the word that it waits", () => said.length > 0);
    expect(lives(info)).toBe(true);
    rmSync(hangFile(world.home));
    expect(await stopping).toEqual({ runs: { running: 0, waiting: 0 }, forced: null });
    expect(said).toHaveLength(1);
    expect(await world.log()).toContain("Ends: somebody stopped it");
  }, 60_000);

  test("never ends a process that isn't the service, also if service.json names it", async () => {
    await using world = await World.open();
    await using another = await World.open();
    using silent = await listener();
    // One has the home as its last word, and the other is a real service, but that of another home.
    const sleeper = world.spawn([process.execPath, "-e", "await Bun.sleep(40_000)", world.home]);
    const strangers = [sleeper.pid, (await startIn(another)).pid].map((pid) => ({ pid, started: startOf(pid)! }));
    for (const who of strangers) {
      writeServiceInfo(world.home, { ...who, port: silent.port, version: "0.0.1", token: "secret" });
      const service = new Service(readLiveService(world.home)!);
      const error = await stopService(service, world.home, () => {}, quick).catch((error: Error) => error);
      expect(String(error)).toContain(`process ${who.pid} wasn't ended`);
      expect(lives(who)).toBe(true);
    }
  }, 60_000);

  test("never ends a service whose id was given to it after service.json was written", async () => {
    await using world = await World.open();
    const info = await startIn(world);
    // The command is right, and only the start tells them apart.
    expect(new Service({ ...info, started: thisProcess().started }).endByForce(world.home)).toBe(false);
    expect(lives(info)).toBe(true);
    expect(new Service(info).endByForce(world.home)).toBe(true);
    await until("its end", () => !lives(info));
  }, 60_000);

  test("is for a person: a runner that gets no answer gives up, and lets the service be", async () => {
    await using world = await World.open();
    const info = await startIn(world);
    await hang(world);
    // With less patience than usual, so that it asks only once.
    const turn = new Turn(request(), { home: world.home, script, waitMs: 100 });
    const error = await turn.granted.catch((error: Error) => error);
    expect(error).toBeInstanceOf(NoService);
    expect(String(error)).toContain("no answer for 3 seconds");
    expect(lives(info)).toBe(true);
  }, 60_000);
});

test("a command is that of a service by its script and its home, however that is written", () => {
  const home = mkdtempSync(join(tmpdir(), "kirokiu-home-"));
  try {
    expect(isServiceOf(home, ["bun", "--flag", script, home])).toBe(true);
    expect(isServiceOf(home, ["bun", script, join(home, "/")])).toBe(true);
    for (const words of [[], [home], ["bun", script], ["bun", script, tmpdir()], ["bun", script, `${home}-gone`], ["bun", script, home, "more"], ["bun", "main.ts", home]]) {
      expect(isServiceOf(home, words)).toBe(false);
    }
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("an answer isn't missed because the one who asked got no processor time", async () => {
  let isSilent = false;
  const server = createServer((_, response) => void (isSilent || response.end("{}")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const service = new Service({ ...thisProcess(), port, version: "0.0.1", token: "secret" });
  try {
    const asked = service.status(300);
    Bun.sleepSync(1_000);
    expect(await asked).toEqual({} as never);
    isSilent = true;
    expect(await service.status(300).catch((error) => error)).toBeInstanceOf(NoAnswer);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
