// Checks a kirokiu that is really installed, through its `bin`. The tests use it on a packed copy, and
// CI on one from GitHub: `bun test/installed.ts [path of the bin]`, by default the one in PATH.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";

export const awkwardArguments = [
  "two words",
  "",
  'say "hi"',
  "it's",
  'a\\"b',
  "ends with \\",
  "\\\\server\\share\\",
  "señal → 日本語 🙂",
  "*",
  "$HOME %PATH% `x` $(x)",
  "a & b | c > d < e ^ f ; g",
  "two\nlines\tand a tab",
  " around ",
  "--help",
  "--version",
  "--long",
  "--",
  "-",
  "",
];

/**
 * Throws if something is wrong, and otherwise returns what was checked. `withService` also starts the real service,
 * which grants nothing for its first 10 seconds.
 */
export async function checkInstalled(
  bin: string,
  env: Record<string, string | undefined> = process.env,
  withService = false,
): Promise<string[]> {
  const folder = mkdtempSync(join(tmpdir(), "kirokiu elsewhere "));
  const call = (words: string[], more: Record<string, string | undefined> = {}) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([bin, ...words], {
      cwd: folder,
      env: { ...env, KIROKIU_RUN: undefined, KIROKIU_HOME: join(folder, "home"), ...more },
    });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  };
  try {
    same("--version", call(["--version"]), { exitCode: 0, stdout: `${version}\n`, stderr: "" });
    const rules = await Bun.file(new URL("../SOP.md", import.meta.url)).text();
    same("sop", call(["sop"]), { exitCode: 0, stdout: rules, stderr: "" });

    const script = join(folder, "print.ts");
    await Bun.write(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
    const run = ["run", "a name", "--", process.execPath, script, ...awkwardArguments];
    const expected = { exitCode: 0, stdout: JSON.stringify(awkwardArguments), stderr: "" };
    same("arguments", call(run, { CI: "1" }), expected);
    if (withService) {
      try {
        const { stderr, ...rest } = call(run, { CI: undefined });
        same("run with the service", rest, { exitCode: 0, stdout: expected.stdout });
        if (!/^kirokiu: run 1 waits at place 1: .*\n$/.test(stderr)) throw new Error(`run: not one line: ${stderr}`);
      } finally {
        call(["service", "stop"]);
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const checked = [`version ${version}`, "sop", `${awkwardArguments.length} awkward arguments`];
  return withService ? [...checked, "a run with the service"] : checked;
}

function same(what: string, got: unknown, expected: unknown): void {
  if (Bun.deepEquals(got, expected, true)) return;
  throw new Error(`${what}: got ${JSON.stringify(got)}\nbut expected ${JSON.stringify(expected)}`);
}

/** How long it takes to start, in milliseconds: the median of 20. The last one is the command without kirokiu. */
export function startTimes(bin: string, env: Record<string, string | undefined> = process.env): Record<string, number> {
  const command = [process.execPath, "--version"];
  const calls = { "--version": [bin, "--version"], "a trivial run": [bin, "run", "x", "--", ...command], "its command alone": command };
  const all = Object.entries(calls).map(([name, words]) => ({ name, words, times: [] as number[] }));
  for (let i = 0; i < 20; i++) {
    for (const { words, times } of all) {
      const before = performance.now();
      // Without the service, which would make it wait.
      Bun.spawnSync(words, { env: { ...env, KIROKIU_RUN: undefined, CI: "1" }, stdio: ["ignore", "ignore", "ignore"] });
      times.push(performance.now() - before);
    }
  }
  return Object.fromEntries(all.map(({ name, times }) => [name, Math.round(times.sort((a, b) => a - b)[10]!)]));
}

if (import.meta.main) {
  const bin = process.argv[2] ?? Bun.which("kirokiu");
  if (!bin) throw new Error("kirokiu is not in PATH");
  for (const checked of await checkInstalled(bin, process.env, true)) console.log(`right: ${checked}`);
  for (const [name, ms] of Object.entries(startTimes(bin))) console.log(`${ms} ms: ${name}`);
}
