// Checks a kirokiu that is really installed, through its `bin`. The tests use it on a packed copy, and
// CI on one from GitHub: `bun test/installed.ts [path of the bin]`, by default the one in PATH.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

/** What must not run inside kirokiu: it leaves a file behind, and fails. */
const trap = 'require("node:fs").writeFileSync("sprung", "");\nthrow new Error("This is the code of a project");\n';

/** Projects that change what `bun file.ts` does in their folder. */
const traps: Record<string, Record<string, string>> = {
  "a preload": { "bunfig.toml": 'preload = ["./trap.ts"]\n' },
  "a preload that isn't there": { "bunfig.toml": 'preload = ["./missing.ts"]\n' },
  "another loader": { "bunfig.toml": '[loader]\n".ts" = "text"\n' },
  "another meaning of a word": { "bunfig.toml": "[define]\nprocess = \"'nothing'\"\n" },
  "a broken bunfig.toml": { "bunfig.toml": "= [\n" },
  "paths in tsconfig.json": { "tsconfig.json": '{ "compilerOptions": { "paths": { "*": ["./trap.ts"] } } }\n' },
  "a broken tsconfig.json": { "tsconfig.json": "{{{\n" },
};

/**
 * Throws if something is wrong, and otherwise returns what was checked. `withService` also starts the real service,
 * which grants nothing for its first 10 seconds.
 */
export async function checkInstalled(
  bin: string,
  env: Record<string, string | undefined> = process.env,
  withService = false,
): Promise<string[]> {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "kirokiu elsewhere ")));
  const start = (command: string[], more: Record<string, string | undefined> = {}, cwd = folder) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync(command, {
      cwd,
      env: { ...env, KIROKIU_RUN: undefined, KIROKIU_HOME: join(folder, "home"), ...more },
      stdin: Buffer.from("the input"),
    });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  };
  const call = (words: string[], more?: Record<string, string | undefined>, cwd?: string) => start([bin, ...words], more, cwd);
  const put = (at: string, files: Record<string, string>) => {
    mkdirSync(at, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(at, name), text);
  };
  try {
    same("--version", call(["--version"]), { exitCode: 0, stdout: `${version}\n`, stderr: "" });
    const rules = await Bun.file(new URL("../SOP.md", import.meta.url)).text();
    same("sop", call(["sop"]), { exitCode: 0, stdout: rules, stderr: "" });

    const script = join(folder, "print.ts");
    put(folder, { "print.ts": "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n" });
    const run = ["run", "a name", "--", process.execPath, script, ...awkwardArguments];
    const expected = { exitCode: 0, stdout: JSON.stringify(awkwardArguments), stderr: "" };
    same("arguments", call(run, { CI: "1" }), expected);

    Object.entries(traps).forEach(([name, files], i) => {
      const project = join(folder, `trap ${i}`);
      const sprung = join(project, "sprung");
      put(project, { ...files, "trap.ts": trap });
      // Otherwise the rest would prove nothing.
      const open = start([process.execPath, "--no-env-file", script], {}, project);
      if (Bun.deepEquals(open, { exitCode: 0, stdout: "[]", stderr: "" })) throw new Error(`${name}: it doesn't bother Bun`);
      rmSync(sprung, { force: true });
      same(name, call(["--version"], {}, project), { exitCode: 0, stdout: `${version}\n`, stderr: "" });
      if (existsSync(sprung)) throw new Error(`${name}: code of the project ran inside kirokiu`);
    });

    // One whose own programs need its bunfig.toml.
    const project = join(folder, "a project");
    put(project, {
      "bunfig.toml": 'preload = ["./preload.ts"]\n[define]\nFROM_BUNFIG = "\'yes\'"\n',
      "preload.ts": 'require("node:fs").appendFileSync("preloaded", `${Bun.main}\\n`);\n',
      "show.ts": `const { env, argv } = process;
console.log(JSON.stringify({ env, folder: process.cwd(), args: argv.slice(2), input: await Bun.stdin.text(), set: FROM_BUNFIG }));
process.exit(44);\n`,
    });
    /** The programs that its preload ran in. */
    const preloaded = () => {
      const programs = readFileSync(join(project, "preloaded"), "utf8").trim().split("\n");
      rmSync(join(project, "preloaded"));
      return programs;
    };
    const show = [process.execPath, "show.ts", "x"];
    const direct = start(show, { CI: "1" }, project);
    if (direct.exitCode !== 44 || JSON.parse(direct.stdout).set !== "yes") throw new Error(`without kirokiu: ${direct.stderr}`);
    same("its preload without kirokiu", preloaded(), [join(project, "show.ts")]);
    same("a program of a project", call(["run", "x", "--", ...show], { CI: "1" }, project), direct);
    same("its preload", preloaded(), [join(project, "show.ts")]);

    if (process.platform === "win32") {
      // Bun would say 44, so cmd.exe has to read it.
      const { stdout } = Bun.spawnSync(["cmd", "/d", "/v:on", "/s", "/c", `""${bin}" run x -- cmd /c exit 300 & echo !errorlevel!"`], {
        env: { ...env, KIROKIU_RUN: undefined, CI: "1" },
        windowsVerbatimArguments: true,
      });
      same("a high exit code", stdout.toString().trim(), "300");
    }

    if (withService) {
      // The service works in the home folder.
      put(join(folder, "home"), { "bunfig.toml": traps["a preload"]!["bunfig.toml"]!, "trap.ts": trap });
      try {
        const { stderr, ...rest } = call(run, { CI: undefined }, project);
        same("run with the service", rest, { exitCode: 0, stdout: expected.stdout });
        same("its preload", preloaded(), [script]);
        // The page is made from its source where it is, so all of it has to be there.
        const link = call(["open", "--link"]).stdout.trim();
        const entered = await fetch(link);
        const headers = { cookie: entered.headers.get("set-cookie")!.split(";")[0]! };
        for (const path of ["/", "/words.ts", "/page/now.ts", "/page/chart.ts", "/page/page.css", "/page/martian-mono.woff2", "/page/icon.svg"]) {
          const { status } = await fetch(new URL(path, link), { headers });
          same(`the dashboard, ${path}`, status, 200);
        }
        if (existsSync(join(folder, "home/sprung"))) throw new Error("code from the home folder ran in the service");
        if (!/^kirokiu: run 1 waits at place 1: .*\n$/.test(stderr)) throw new Error(`run: not one line: ${stderr}`);
      } finally {
        call(["service", "stop"]);
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const checked = [
    `version ${version}`,
    "sop",
    `${awkwardArguments.length} awkward arguments`,
    `${Object.keys(traps).length} projects that bother Bun`,
    "a program of a project with a bunfig.toml",
  ];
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
