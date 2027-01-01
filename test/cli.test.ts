import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commands } from "../src/commands/index.ts";

function kirokiu(...words: string[]) {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), ...words], {
    env: { ...process.env, KIROKIU_RUN: undefined, CI: undefined, KIROKIU_HOME: join(tmpdir(), "kirokiu-test-that-is-never-made") },
  });
  return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
}

test("--help lists every command", () => {
  const { exitCode, stdout } = kirokiu("--help");
  expect(exitCode).toBe(0);
  for (const command of commands) expect(stdout).toContain(`\n  ${command.name} `);
});

test("without a command it shows the help, and fails", () => {
  const { exitCode, stdout, stderr } = kirokiu();
  expect({ exitCode, stdout }).toEqual({ exitCode: 64, stdout: "" });
  expect(stderr).toContain("Usage: kirokiu <command>");
});

test("a command explains itself with --help and with help", () => {
  const { exitCode, stdout } = kirokiu("run", "--help");
  expect(exitCode).toBe(0);
  expect(stdout).toContain("Usage: kirokiu run [--long | --alone] [--work N] [--by WHO] <name> -- <command...>\n");
  expect(kirokiu("help", "run")).toEqual({ exitCode: 0, stdout, stderr: "" });
});

test("an unknown command fails, and points to the help", () => {
  const { exitCode, stderr } = kirokiu("kill", "42");
  expect({ exitCode, stderr }).toEqual({ exitCode: 64, stderr: 'There is no command "kill"\nSee: kirokiu --help\n' });
});

test("bad usage fails, says what is wrong and points to the command's help", () => {
  const { exitCode, stdout, stderr } = kirokiu("run", "--fast", "test", "--", "true");
  expect({ exitCode, stdout }).toEqual({ exitCode: 64, stdout: "" });
  expect(stderr).toBe("kirokiu run has no option --fast\nSee: kirokiu run --help\n");
});

test("a command that isn't built yet says so, and fails", () => {
  const { exitCode, stdout, stderr } = kirokiu("queue", "--json");
  expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
  expect(stderr).toContain("kirokiu queue doesn't exist yet");
});
