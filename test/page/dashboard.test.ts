// What a person does on the page, with a real service and real runs.

import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { lives } from "../../src/platform/process.ts";
import { browserCommand } from "../../src/platform/browser.ts";
import { kirokiu, outcome, until, World } from "../service/world.ts";
import { ask, enter, Visitor } from "./visitor.ts";

const child = (...words: string[]) => [process.execPath, join(import.meta.dir, "../runner/child.ts"), ...words];
const idle = [process.execPath, "-e", "setInterval(() => {}, 1000)"];
const states = (world: World) => world.rows().map(({ state, exitCode }) => [state, exitCode]);
const isRunning = (world: World, id: number) => until(`run ${id}`, () => world.rows()[id - 1]?.state === "running");

async function visit(world: World) {
  const service = await world.readyService();
  const pass = await enter(service.port, await service.ticket());
  const visitor = new Visitor(service.port, pass);
  await visitor.hears("queue");
  return { service, pass, visitor };
}

describe.concurrent("on the page", () => {
  test("stopping a run ends its command with all that it started, its caller reads who did it, and the next one starts", async () => {
    await using world = await World.open();
    const { visitor } = await visit(world);
    const run = world.spawn([...kirokiu, "run", "x", "--alone", "--", ...child("tree")]);
    const tree = await until("the tree", () => {
      const { command, child, apart } = world.children();
      return command && child && apart && [command, child, apart];
    });
    const next = world.spawn([...kirokiu, "run", "next", "--", process.execPath, "-e", "0"]);
    await until("the next one", () => world.rows().length === 2);
    await visitor.hears("queue", ({ queue }) => queue.waiting.length === 1);
    expect(await visitor.order({ do: "stop", run: 1 })).toBeNull();
    const { exitCode, stderr } = await outcome(run);
    expect({ exitCode, stderr }).toEqual({ exitCode: 143, stderr: expect.stringContaining("a person stopped this run on the dashboard") });
    await until("the end of the tree", () => !tree.some(lives));
    expect(await next.exited).toBe(0);
    expect(states(world)).toEqual([["stopped", 143], ["passed", 0]]);
  }, 60_000);

  test("one that waits never starts once it was stopped there", async () => {
    await using world = await World.open();
    const { visitor } = await visit(world);
    world.spawn([...kirokiu, "run", "first", "--alone", "--", ...idle]);
    await isRunning(world, 1);
    const second = world.spawn([...kirokiu, "run", "second", "--", ...child("tree")]);
    await until("the second", () => world.rows().length === 2);
    await visitor.hears("queue", ({ queue }) => queue.waiting.length === 1);
    expect(await visitor.order({ do: "stop", run: 2 })).toBeNull();
    const { exitCode, stderr } = await outcome(second);
    expect({ exitCode, stderr }).toEqual({ exitCode: 143, stderr: expect.stringContaining("a person stopped this run on the dashboard") });
    expect([states(world)[1], world.children()]).toEqual([["stopped", null], {}]);
  }, 60_000);

  test("taking back the turn of a hold frees it, says so to its caller, and never touches the caller's work", async () => {
    await using world = await World.open();
    const { visitor } = await visit(world);
    const hold = world.spawn([...kirokiu, "hold", "x", "--alone"]);
    await isRunning(world, 1);
    await visitor.hears("queue", ({ queue }) => queue.running.length === 1);
    expect(await visitor.order({ do: "stop", run: 1 })).toBeNull();
    const { exitCode, stdout, stderr } = await outcome(hold);
    expect({ exitCode, stdout }).toEqual({ exitCode: 143, stdout: "granted 1\n" });
    expect(stderr).toContain("a person took this turn back on the dashboard. What goes on now does so outside the queue: stop it");
    // Its caller is this test, which still runs.
    expect(states(world)).toEqual([["stopped", 143]]);
  }, 60_000);

  test("a pause holds over a restart of the service, and `kirokiu queue` shows it until a person ends it", async () => {
    await using world = await World.open();
    const { visitor, pass } = await visit(world);
    expect(await visitor.order({ do: "pause" })).toBeNull();
    expect((await world.kirokiu("queue")).stdout).toStartWith("A person paused the queue at ");
    expect(await world.kirokiu("service", "stop")).toMatchObject({ exitCode: 0 });
    const after = await world.readyService();
    const run = world.spawn([...kirokiu, "run", "x", "--", process.execPath, "-e", "0"]);
    await until("the run", () => world.rows().length === 1);
    const json = JSON.parse((await world.kirokiu("queue", "--json")).stdout);
    expect(json).toMatchObject({ pausedSince: expect.any(Number), running: [], waiting: [{ reasons: [{ type: "paused" }] }] });

    // The browser is let in by one service only.
    expect((await ask(after.port, "/", { cookie: pass.cookie })).status).toBe(401);
    const again = new Visitor(after.port, await enter(after.port, await after.ticket()));
    await again.hears("queue", ({ queue }) => queue.pausedSince !== null);
    expect(await again.order({ do: "go-on" })).toBeNull();
    expect(await run.exited).toBe(0);
    expect(JSON.parse((await world.kirokiu("queue", "--json")).stdout).pausedSince).toBeNull();
  }, 60_000);

  // With a browser that only writes down what it was given. Elsewhere it isn't found by PATH.
  test.if(process.platform === "linux")("`kirokiu open` leads the browser there by a file for the user alone, and deletes it", async () => {
    await using world = await World.open();
    const service = await world.readyService();
    const bin = join(world.home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "xdg-open"), '#!/bin/sh\necho "$1" > "$KIROKIU_HOME/draft"; mv "$KIROKIU_HOME/draft" "$KIROKIU_HOME/opened"\n');
    chmodSync(join(bin, "xdg-open"), 0o755);
    const open = world.spawn([...kirokiu, "open"], { PATH: [bin, process.env.PATH].join(delimiter) });
    const file = (await until("the browser", () => existsSync(join(world.home, "opened")) && readFileSync(join(world.home, "opened"), "utf8"))).trim();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const ticket = readFileSync(file, "utf8").match(/ticket=([0-9a-f]{64})"/)![1]!;
    expect((await enter(service.port, ticket)).answer.status).toBe(200);
    expect(await outcome(open)).toMatchObject({ exitCode: 0, stdout: "The dashboard is open in your browser.\n" });
    expect(existsSync(file)).toBe(false);
  }, 60_000);

  test("`kirokiu open --link` prints a link that works once, and no secret is in the log or in the command line for others", async () => {
    await using world = await World.open();
    const service = await world.readyService();
    const { exitCode, stdout } = await world.kirokiu("open", "--link");
    const ticket = stdout.match(/^http:\/\/127\.0\.0\.1:\d+\/open\?ticket=([0-9a-f]{64})\n$/)?.[1] ?? "";
    const { answer, key, cookie } = await enter(service.port, ticket);
    expect([exitCode, answer.status, (await enter(service.port, ticket)).answer.status]).toEqual([0, 200, 401]);
    const log = await world.log();
    for (const secret of [ticket, key, cookie.split("=")[1]!]) expect(log).not.toContain(secret);
    for (const system of ["darwin", "linux"] as const) {
      const file = join(world.home, `${system}.html`);
      const command = browserCommand(stdout.trim(), file, system);
      expect(command.join(" ")).not.toContain("ticket");
      expect(await Bun.file(file).text()).toContain(ticket);
    }
  }, 60_000);
});
