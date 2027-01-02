import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { answerTo, findProjectFile, instead, isHeavy, parseProject, projectFiles, rulesFor, type Shell } from "../../src/hook/kirokiu-hook.ts";
import { hookName, writeCopy } from "../../src/setup/copies.ts";
import { hookHandler } from "../../src/setup/hook-entry.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "kirokiu hook ")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
};
const repo = join(folder, "repo");
write("repo/.git/HEAD", "");
write("repo/kirokiu.json", '{ "heavy": ["bun run test:slow", "bun test", "scripts/slow.sh --all", "make bench *"] }');
write("repo/deep/er/file", "");

/** What the hook says to write instead, or null if the command may start. */
const better = (command: string, shell: Shell = "bash", from = repo) => instead(command, shell, from)?.command ?? null;

const turn = "kirokiu run test:slow -- ";
/** `^` is where kirokiu has to come in. */
const stopped = (marked: string, shell?: Shell) =>
  expect(better(marked.replaceAll("^", ""), shell)).toBe(marked.replaceAll("^", turn));
const passes = (command: string, shell?: Shell) => expect({ command, better: better(command, shell) }).toEqual({ command, better: null });

describe("a heavy command is stopped, and what to write instead is ready to copy", () => {
  test.each([
    "^bun run test:slow",
    "^bun  run   test:slow",
    "^bun run test:slow -- --filter x",
    "^bun run test:slow --filter=src/x",
    "^bun run --silent test:slow",
    '^bun run "test:slow"',
    "^/usr/local/bin/bun run test:slow",
    "^bun.exe run test:slow",
    "cd deep && ^bun run test:slow",
    "git status; ^bun run test:slow",
    "git status\n^bun run test:slow",
    "git fetch || ^bun run test:slow &",
    "^bun run test:slow 2>&1 | tail -20",
    "^bun run test:slow &> out.txt",
    "^bun run \\\n  test:slow",
    "FORCE_COLOR=1 A='b c' ^bun run test:slow",
    "env A=1 B=2 true; ^env A=1 bun run test:slow",
    "^timeout 600 bun run test:slow",
    "^nice -n 10 bun run test:slow",
    "time ^bun run test:slow",
    "if ^bun run test:slow; then echo right; fi",
    "for i in 1 2; do ^bun run test:slow; done",
    "(cd deep && ^bun run test:slow)",
    "out=$(^bun run test:slow 2>&1); echo $out",
    'echo "it says $(^bun run test:slow)"',
    "^bash -c 'cd deep && bun run test:slow'",
    '^bash -lc "bun run test:slow | tail"',
    '^cmd /c "bun run test:slow"',
    "^cmd //c bun run test:slow",
    "^bun run test:slow && ^bun run test:slow",
    "cat > notes <<EOF\nnothing\nEOF\n^bun run test:slow",
    "# first\n^bun run test:slow # and last",
  ])("%j", (marked) => stopped(marked));

  test.each([
    "^bun run test:slow",
    "cd deep; ^bun run test:slow -- --filter x",
    "Set-Location -Path 'deep'; ^bun run test:slow",
    "$env:FORCE_COLOR = '1'; ^bun run test:slow",
    "$out = ^bun run test:slow 2>&1 | Select-Object -Last 20",
    "& ^bun run test:slow",
    '& ^"C:\\Program Files\\bun\\bun.exe" run test:slow',
    "^bun run `\r\n  test:slow *> out.txt",
    "if ($?) { ^bun run test:slow }",
    "Measure-Command { ^bun run test:slow }",
    "try { ^bun run test:slow } finally { 'end' }",
    '^powershell -NoProfile -Command "cd deep; bun run test:slow"',
    '^bash -c "bun run test:slow"',
    "<# why #> ^bun run test:slow",
  ])("in PowerShell: %j", (marked) => stopped(marked, "powershell"));
});

describe("what only mentions it, or has its turn, starts at once", () => {
  test.each([
    "git status",
    "bun run test:slower",
    "bun run typecheck",
    "echo bun run test:slow",
    "grep -rn 'bun run test:slow' .",
    'git commit -m "Fix it; bun run test:slow is green"',
    "git commit -m 'one\nbun run test:slow\ntwo'",
    "git commit -F - <<'EOF'\nFix it\nbun run test:slow\nEOF",
    "git commit -m \"$(cat <<'EOF'\nFix it\n\nbun run test:slow\nEOF\n)\"",
    "cat <<-EOF\n\tbun run test:slow\n\tEOF",
    "ls # bun run test:slow",
    "bun run test:slow --help",
    "kirokiu run test:slow -- bun run test:slow",
    "cd deep && kirokiu run test:slow -- bash -c 'bun run test:slow'",
    "bun scripts/heavy.ts test:slow -- bun run test:slow",
    "echo 'an open quote; bun run test:slow",
    "",
  ])("%j", (command) => passes(command));

  test.each([
    "Write-Output 'bun run test:slow'",
    "git commit -m @'\nFix it\nbun run test:slow\n'@",
    'git commit -m @"\nbun run test:slow\n"@',
    "Select-String -Pattern 'bun run test:slow' *.md",
    "<# bun run test:slow #> ls",
    "kirokiu run test:slow -- bun run test:slow",
  ])("in PowerShell: %j", (command) => passes(command, "powershell"));
});

test("a part of a heavy command starts at once: one file, or a name behind it", () => {
  expect(better("bun test")).toBe("kirokiu run test -- bun test");
  expect(better("bun test --timeout 5000")).not.toBeNull();
  for (const part of ["src/a.test.ts", "a.test.ts", "scheduler", "--timeout 5000 src/a.test.ts"]) passes(`bun test ${part}`);
});

test("with a star at its end everything behind it is heavy too", () => {
  expect(better("make bench")).toBe("kirokiu run bench -- make bench");
  expect(better("make bench library src/a.ts")).not.toBeNull();
  passes("make benchmark");
});

test("a script is known by its path, however it is written", () => {
  for (const command of ["scripts/slow.sh --all", "./scripts/slow.sh --all", "scripts\\\\slow.sh --all"]) {
    expect(better(command)).toBe(`kirokiu run slow.sh -- ${command}`);
  }
  passes("slow.sh --all");
  passes("scripts/slow.sh");
});

describe("which kirokiu.json counts", () => {
  test("that of the folder where the command runs, and of those above it", () => {
    expect(better("bun test", "bash", join(repo, "deep/er"))).not.toBeNull();
    expect(better("bun test", "bash", folder)).toBeNull();
    expect(better("cd repo/deep && bun test", "bash", folder)).toBe("cd repo/deep && kirokiu run test -- bun test");
    expect(better("(cd repo && ls); bun test", "bash", folder)).toBeNull();
  });

  test("not one above the repo, also where .git is the file of a worktree", () => {
    write("repo/worktree/.git", "gitdir: elsewhere\n");
    expect(findProjectFile(join(repo, "worktree"))).toBeNull();
    write("repo/worktree/kirokiu.json", '{ "heavy": ["cargo test"] }');
    expect(better("bun test", "bash", join(repo, "worktree"))).toBeNull();
    expect(better("cargo test", "bash", join(repo, "worktree"))).not.toBeNull();
  });

  // Windows shortens names so: `LONGNA~1`.
  test("a ~ inside of a name is nothing special, and where ~ or a variable leads isn't known", () => {
    write("short~1/kirokiu.json", '{ "heavy": ["bun test"] }');
    expect(better("cd short~1 && bun test", "bash", folder)).not.toBeNull();
    for (const unknown of ["~", "~/repo", "$REPO", "$(git rev-parse --show-toplevel)"]) {
      expect(better(`cd ${unknown} && bun test`, "bash", folder)).toBeNull();
      expect(better(`cd ${unknown} && bun test`)).not.toBeNull();
    }
  });

  test.if(process.platform === "win32")("Git Bash's way to write a drive is understood", () => {
    const path = repo.replace(/^(\w):/, (_, drive: string) => `/${drive.toLowerCase()}`).replaceAll("\\", "/");
    expect(better(`cd "${path}" && bun test`, "bash", folder)).not.toBeNull();
  });
});

describe("mistakes in kirokiu.json are named, and what is right still counts", () => {
  const mistakesIn = (text: string) => parseProject(text).mistakes;

  test("each mistake", () => {
    expect(mistakesIn('\uFEFF{ "heavy": ["bun test"] }')).toEqual([]);
    expect(mistakesIn("{ heavy }")[0]).toStartWith("it isn't valid JSON: ");
    expect(mistakesIn("[]")).toEqual(['it must be an object, such as { "heavy": ["bun run test:slow"] }']);
    expect(mistakesIn("{}")).toEqual(['"heavy" must be a list of commands, such as ["bun run test:slow"]']);
    expect(mistakesIn('{ "heavy": [], "light": [] }')).toEqual(['"light" is not a setting. There is only "heavy"']);
    expect(mistakesIn('{ "heavy": [1, "a && b", "kirokiu run x -- y"] }')).toEqual([
      '1 in "heavy" must be a command in quotes',
      '"a && b" in "heavy" must be one command, without && or the like',
      '"kirokiu run x -- y" in "heavy" asks for its turn by itself, so it doesn\'t belong in the list',
    ]);
  });

  test("the rest of the list", () => {
    const { heavy } = parseProject('{ "heavy": [1, "bun test"], "light": [] }');
    expect(heavy.map((each) => isHeavy(each, ["bun", "test"]))).toEqual([true]);
  });
});

describe("who gets the rules when it starts", () => {
  const sop = readFileSync(join(import.meta.dir, "../../SOP.md"), "utf8");
  write("many/one/kirokiu.json", '{ "heavy": [] }');
  write("many/two/kirokiu.json", "broken");
  write("many/three/README.md", "");
  write("many/four/deep/kirokiu.json", '{ "heavy": [] }');
  // A worktree has a file there.
  write("many/tree/.git", "gitdir: elsewhere");
  write("many/tree/kirokiu.json", '{ "heavy": [] }');
  const many = join(folder, "many");

  test("in a folder that holds projects it is those right below that take part, and they are named", () => {
    const files = ["one", "tree", "two"].map((name) => join(many, name, "kirokiu.json"));
    expect(projectFiles(many)).toEqual(files);
    for (const file of files) expect(rulesFor(many, () => sop)).toContain(`- ${file}\n`);
    expect(projectFiles(join(many, "tree"))).toEqual([files[1]!]);
    expect(projectFiles(join(many, "three"))).toEqual([]);
  });

  test("below the user's own folder and the root nothing is looked for", () => {
    expect(projectFiles(many, many)).toEqual([]);
    expect(projectFiles(parse(folder).root)).toEqual([]);
  });

  test("the rules are only read where they are needed", () => {
    const fail = () => {
      throw new Error("Nobody asked for them");
    };
    expect(rulesFor(join(many, "three"), fail)).toBe("");
  });

  // Claude Code gives agents only the first 2,000 characters of what is longer.
  test("they stay below 10,000 characters, however many projects there are", () => {
    for (let i = 0; i < 60; i++) write(`crowd/${"x".repeat(60)}${i}/kirokiu.json`, "{}");
    const said = rulesFor(join(folder, "crowd"), () => sop);
    expect(said).toContain("- and 40 more\n");
    expect(said).toEndWith(sop);
    expect(said.length).toBeLessThan(10_000);
  });
});

describe("as Claude Code calls it", () => {
  const script = join(import.meta.dir, "../../src/hook/kirokiu-hook.ts");
  const input = (command: unknown, cwd: unknown = repo, tool_name = "Bash") =>
    JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input: { command }, cwd });
  const call = (stdin: string, env: Record<string, string | undefined> = {}) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, "--no-env-file", script], {
      stdin: Buffer.from(stdin),
      env: { ...process.env, KIROKIU_RUN: undefined, CI: undefined, ...env },
    });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  };
  const silent = { exitCode: 0, stdout: "", stderr: "" };

  test("it denies the call, with the reason and the command to copy", () => {
    const { exitCode, stdout, stderr } = call(input("cd deep && bun run test:slow"));
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    const { hookSpecificOutput } = JSON.parse(stdout);
    expect(hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(hookSpecificOutput.permissionDecisionReason).toContain(`\n\ncd deep && ${turn}bun run test:slow\n\n`);
    expect(hookSpecificOutput.permissionDecisionReason).toContain(join(repo, "kirokiu.json"));
  });

  test("it works the same whatever Bun finds in the folder that the agent is in", () => {
    writeCopy(folder, hookName);
    const { command, args } = hookHandler(folder);
    const trap = 'require("node:fs").writeFileSync("sprung", "");\nthrow new Error("This is the code of a project");\n';
    const traps = {
      "bunfig.toml": 'preload = ["./trap.ts"]\n',
      "tsconfig.json": '{ "compilerOptions": { "paths": { "*": ["./trap.ts"] } } }\n',
    };
    for (const [name, text] of Object.entries(traps)) {
      write(`with ${name}/${name}`, text);
      write(`with ${name}/trap.ts`, trap);
      const cwd = join(folder, `with ${name}`);
      const { exitCode, stdout, stderr } = Bun.spawnSync([command, ...args], {
        cwd,
        stdin: Buffer.from(input("bun test", repo)),
        env: { ...process.env, KIROKIU_RUN: undefined, CI: undefined },
      });
      expect({ name, exitCode, stderr: stderr.toString() }).toEqual({ name, exitCode: 0, stderr: "" });
      expect(stdout.toString()).toContain('"deny"');
      expect(existsSync(join(cwd, "sprung"))).toBe(false);
    }
  });

  test("it says nothing where nothing is heavy", () => {
    expect(call(input("git status"))).toEqual(silent);
  });

  test("it lets everything through if something is wrong with itself", () => {
    write("broken/kirokiu.json", '{ "heavy": ["bun test"');
    write("odd/kirokiu.json/is-a-folder", "");
    for (const wrong of ["", "{", "null", "{}", input(7), input("bun test", 7), input("bun test", join(folder, "gone"))]) {
      expect({ wrong, ...call(wrong) }).toEqual({ wrong, ...silent });
    }
    expect(call(input("bun test", join(folder, "broken")))).toEqual(silent);
    expect(call(input("bun test", join(folder, "odd")))).toEqual(silent);
    expect(call(input(`${"(".repeat(200_000)}bun test`))).toEqual(silent);
  }, 30_000);

  test("it stops nothing inside a turn and on CI", () => {
    const heavy = input("bun test");
    expect(answerTo(heavy, {})).not.toBe("");
    expect(answerTo(heavy, { CI: "false", KIROKIU_RUN: "" })).not.toBe("");
    expect(answerTo(heavy, { CI: "true" })).toBe("");
    expect(answerTo(heavy, { KIROKIU_RUN: "7" })).toBe("");
  });

  test("it reads PowerShell's commands as PowerShell does", () => {
    const quoted = "echo `\"; bun test; `\"";
    expect(answerTo(input(quoted, repo, "PowerShell"), {})).not.toBe("");
    expect(answerTo(input("echo \\\"; bun test", repo, "Bash"), {})).not.toBe("");
  });

  test("without the rules beside it, a session starts as if nothing were there", () => {
    expect(call(JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: repo }))).toEqual(silent);
  });

  // So that setup can copy it, and because each import is time that every shell command waits.
  test("it is one file, and imports only what Bun has built in", () => {
    const imports = [...readFileSync(script, "utf8").matchAll(/^import .* from "(.*)";$/gm)].map(([, from]) => from);
    expect(imports).toEqual(["node:fs", "node:os", "node:path"]);
  });
});
