import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { lives } from "../src/platform/process.ts";
import { awkwardArguments, checkInstalled } from "./installed.ts";
import { until, World } from "./service/world.ts";

// Packs this folder and installs it "globally" into a temporary folder, with the shims that Bun makes there.
const folder = mkdtempSync(join(tmpdir(), "kirokiu-install-"));
const env = {
  ...process.env,
  KIROKIU_RUN: undefined,
  CI: undefined,
  BUN_INSTALL: folder,
  BUN_INSTALL_BIN: join(folder, "bin"),
  BUN_INSTALL_GLOBAL_DIR: join(folder, "global"),
  BUN_INSTALL_CACHE_DIR: join(folder, "cache"),
};
const bin = join(folder, "bin", process.platform === "win32" ? "kirokiu.exe" : "kirokiu");

beforeAll(() => {
  const packed = join(folder, "packed");
  bun(["pm", "pack", "--quiet", "--destination", packed]);
  const [archive] = readdirSync(packed);
  bun(["install", "--global", join(packed, archive!)]);
}, 30_000);

afterAll(() => rmSync(folder, { recursive: true, force: true }));

function bun(words: string[]): void {
  const { exitCode, stderr } = Bun.spawnSync([process.execPath, ...words], { cwd: join(import.meta.dir, ".."), env });
  if (exitCode !== 0) throw new Error(`bun ${words.join(" ")}: ${stderr}`);
}

test("the installed command works from another folder, and gets its arguments untouched", async () => {
  expect(await checkInstalled(bin, env)).toHaveLength(3);
}, 20_000);

test("the .env of the folder it is called from doesn't reach it", () => {
  const project = join(folder, "project");
  mkdirSync(project);
  writeFileSync(join(project, ".env"), "FROM_THE_PROJECT=yes\n");
  const probe = join(project, "probe.ts");
  writeFileSync(probe, 'console.error("FROM_THE_PROJECT" in process.env ? "leaked" : "clean");\n');
  const { stdout, stderr } = Bun.spawnSync([bin, "--version"], {
    cwd: project,
    env: { ...env, BUN_OPTIONS: "--preload=./probe.ts" },
  });
  expect(stdout.toString()).not.toBe("");
  expect(stderr.toString().trim()).toBe("clean");
});

test("ending the installed command by force ends what it runs, also where it is a program that starts Bun", async () => {
  await using world = await World.open();
  const words = ["run", "x", "--", process.execPath, join(import.meta.dir, "runner/child.ts"), "stay", "command"];
  const run = world.spawn([bin, ...words], { ...env, KIROKIU_HOME: world.home, CI: "1" });
  const command = await until("the command", () => world.children().command);
  process.kill(run.pid, "SIGKILL");
  await until("its end", () => !lives(command));
}, 30_000);

describe("the launcher of examples/, as a project calls it", () => {
  const launcher = join(import.meta.dir, "../examples/heavy.ts");
  const project = join(folder, "a project");
  mkdirSync(project);
  const print = join(project, "print.ts");
  writeFileSync(print, "process.stdout.write(JSON.stringify([process.argv.slice(2), await Bun.stdin.text()]));\nprocess.exit(7);\n");
  const empty = join(folder, "empty");
  mkdirSync(empty);
  // Inside a turn, so that nothing waits for a service.
  const ways = {
    "through kirokiu": { PATH: [join(folder, "bin"), dirname(process.execPath), process.env.PATH].join(delimiter), KIROKIU_RUN: "1" },
    "on CI, without kirokiu": { PATH: empty, CI: "true" },
  };
  const launch = (words: string[], more: Record<string, string>) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, launcher, ...words], {
      cwd: project,
      env: { ...env, ...more },
      stdin: Buffer.from("some input"),
    });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  };

  test.each(Object.entries(ways))("%s: arguments, input, output and exit code pass through", (_, way) => {
    const { exitCode, stdout, stderr } = launch(["--long", "a name", "--", process.execPath, print, ...awkwardArguments], way);
    expect({ exitCode, stderr }).toEqual({ exitCode: 7, stderr: "" });
    expect(JSON.parse(stdout)).toEqual([awkwardArguments, "some input"]);
  }, 20_000);

  test("it is kirokiu that runs the command", () => {
    const { exitCode, stderr } = launch(["--fast", "x", "--", "true"], ways["through kirokiu"]);
    expect({ exitCode, stderr }).toEqual({ exitCode: 64, stderr: expect.stringContaining("kirokiu run has no option --fast") });
  }, 20_000);

  test("without kirokiu it runs nothing, fails and says how to install it", () => {
    const { exitCode, stdout, stderr } = launch(["x", "--", process.execPath, print], { PATH: empty });
    expect({ exitCode, stdout }).toEqual({ exitCode: 127, stdout: "" });
    expect(stderr).toContain("bun install -g github:unreliable-mirrors/kirokiu\n");
  });

  test.if(process.platform === "win32")("an exit code of 256 doesn't become 0", () => {
    expect(launch(["x", "--", "cmd.exe", "/c", "exit 256"], { ...ways["on CI, without kirokiu"], PATH: process.env.PATH! }).exitCode).toBe(1);
  });

  test.if(process.platform !== "win32")("on CI a signal ends the command, and the exit code says so", async () => {
    await using world = await World.open();
    const command = ["sh", "-c", 'echo > "$KIROKIU_HOME/started"; exec sleep 30'];
    const run = world.spawn([process.execPath, launcher, "x", "--", ...command], { ...env, CI: "1", KIROKIU_HOME: world.home });
    await until("the command", () => existsSync(join(world.home, "started")));
    process.kill(run.pid, "SIGTERM");
    expect(await run.exited).toBe(143);
  }, 30_000);

  // On Windows a console sends Ctrl+C to everybody in it, and on the others only the launcher gets the signal here.
  const signals = process.platform === "win32" ? [["Ctrl+C", 130]] as const : [["SIGINT", 130], ["SIGTERM", 143]] as const;
  for (const [signal, exitCode] of signals) {
    test(`through kirokiu: ${signal} ends the command, and the exit code says so`, async () => {
      await using world = await World.open();
      const press = process.platform === "win32" ? [process.execPath, join(import.meta.dir, "runner/console.ts"), "0"] : [];
      const command = [process.execPath, join(import.meta.dir, "runner/child.ts"), "stay", "command"];
      const run = world.spawn([...press, process.execPath, launcher, "x", "--", ...command], { ...env, ...ways["through kirokiu"], KIROKIU_HOME: world.home });
      const child = await until("the command", () => world.children().command);
      if (press.length > 0) run.stdin.write("now\n");
      else process.kill(run.pid, signal as NodeJS.Signals);
      void run.stdin.end();
      expect(await run.exited).toBe(exitCode);
      await until("its end", () => !lives(child));
    }, 30_000);
  }
});
