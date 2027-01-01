import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lives } from "../src/platform/process.ts";
import { checkInstalled } from "./installed.ts";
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
