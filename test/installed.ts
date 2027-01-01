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

/** Throws if something is wrong, and otherwise returns what was checked. */
export async function checkInstalled(bin: string, env: Record<string, string | undefined> = process.env): Promise<string[]> {
  const folder = mkdtempSync(join(tmpdir(), "kirokiu elsewhere "));
  const call = (...words: string[]) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([bin, ...words], {
      cwd: folder,
      env: { ...env, KIROKIU_HOME: join(folder, "home") },
    });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  };
  try {
    same("--version", call("--version"), { exitCode: 0, stdout: `${version}\n`, stderr: "" });
    const rules = await Bun.file(new URL("../SOP.md", import.meta.url)).text();
    same("sop", call("sop"), { exitCode: 0, stdout: rules, stderr: "" });

    // `run` can't run anything yet, but it says which command reached it.
    const run = call("run", "a name", "--", ...awkwardArguments);
    const shown = run.stderr.match(/The command was: (.*)/)?.[1];
    if (run.exitCode === 0 || !shown) throw new Error(`run: not the expected answer: ${JSON.stringify(run)}`);
    same("arguments", JSON.parse(shown), awkwardArguments);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return [`version ${version}`, "sop", `${awkwardArguments.length} awkward arguments`];
}

function same(what: string, got: unknown, expected: unknown): void {
  if (Bun.deepEquals(got, expected, true)) return;
  throw new Error(`${what}: got ${JSON.stringify(got)}\nbut expected ${JSON.stringify(expected)}`);
}

if (import.meta.main) {
  const bin = process.argv[2] ?? Bun.which("kirokiu");
  if (!bin) throw new Error("kirokiu is not in PATH");
  for (const checked of await checkInstalled(bin)) console.log(`right: ${checked}`);
}
