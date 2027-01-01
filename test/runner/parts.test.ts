// The parts of `kirokiu run` that need no process.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findProgram } from "../../src/platform/program.ts";
import { RunLog } from "../../src/runner/log.ts";
import { projectOf } from "../../src/runner/project.ts";
import { makeWaitingLines } from "../../src/runner/waiting.ts";
import type { Reason } from "../../src/scheduler/types.ts";
import { duration, reasonInWords } from "../../src/words.ts";

const onWindows = process.platform === "win32";
const folder = mkdtempSync(join(tmpdir(), "kirokiu-runner-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function files(name: string, content: Record<string, string>): string {
  const root = join(folder, name);
  for (const [path, text] of Object.entries(content)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text, { mode: 0o755 });
  }
  return root;
}

describe("the lines of one that waits", () => {
  const processors: Reason = { type: "processors", needs: 4, left: 1.53 };

  function hear(...places: [place: number, reason: Reason, expectedStart?: number | null][]): string[] {
    const lines: string[] = [];
    const tell = makeWaitingLines((line) => lines.push(line), () => 0);
    for (const [place, reason, expectedStart = null] of places) tell({ id: 7, place, reasons: [reason], expectedStart });
    return lines;
  }

  test("come again only when the place changes, whatever else does", () => {
    const lines = hear([3, processors], [3, processors, 60_000], [3, { type: "paused" }], [2, processors], [2, processors], [1, processors]);
    expect(lines.map((line) => line.match(/place \d/)?.[0])).toEqual(["place 3", "place 2", "place 1"]);
    expect(lines[0]).toBe(
      "run 7 waits at place 3: it needs 4 processors, and 1.5 are left. Expected start: not known yet",
    );
  });

  test("a service that begins is told once, then the real reason, and nothing when another service begins later", () => {
    const beginning: Reason = { type: "beginning" };
    const lines = hear([1, beginning], [2, beginning], [2, processors], [2, beginning], [2, processors]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("has just started");
    expect(lines[1]).toContain("4 processors");
  });

  test("every reason has plain words, and times are short", () => {
    const reasons: Reason[] = [
      { type: "paused" },
      { type: "beginning" },
      { type: "low-memory", freeGiB: 0.42 },
      { type: "alone-runs", run: 3 },
      { type: "wants-alone", running: 1 },
      processors,
      { type: "memory", needsGiB: 6, leftGiB: 0 },
      { type: "long-room" },
      { type: "reserved", run: 3, start: 0 },
    ];
    const words = reasons.map(reasonInWords);
    expect(new Set(words).size).toBe(reasons.length);
    for (const each of words) expect(each).toMatch(/^[a-z]/);
    expect([-5_000, 20_000, 12 * 60_000, 60 * 60_000, 135 * 60_000].map(duration)).toEqual([
      "less than a minute",
      "less than a minute",
      "12 min",
      "1 h",
      "2 h 15 min",
    ]);
  });
});

describe("the project of a run", () => {
  const commit = "a".repeat(40);

  test("is the name of the remote, for every form of its address", () => {
    const addresses = {
      "https://example.com/who/game.git": "game",
      "git@example.com:who/game": "game",
      "ssh://git@example.com:22/who/game.git/": "game",
      "C:\\copies\\game.git": "game",
    };
    for (const [i, [url, name]] of Object.entries(addresses).entries()) {
      const config = `[remote "other"]\n\turl = /somewhere/else\n[remote "origin"]\n\turl = ${url}\n[branch "main"]\n\tremote = origin\n`;
      expect(projectOf(files(`remote ${i}`, { ".git/config": config })).project).toBe(name);
    }
  });

  test("is the folder without a remote or a repo, and then nothing else is known", () => {
    const repo = files("no remote", { ".git/config": "[core]\n\tbare = false\n", ".git/HEAD": `${commit}\n`, "deep/er/file": "" });
    expect(projectOf(join(repo, "deep/er"))).toEqual({ project: "no remote", branch: null, commit });
    const plain = files("plain", { file: "" });
    expect(projectOf(plain)).toEqual({ project: "plain", branch: null, commit: null });
    expect(projectOf(files("broken", { ".git": "what?" }))).toEqual({ project: "broken", branch: null, commit: null });
  });

  test("is the same in a worktree, with a branch of its own, also if its commit is packed", () => {
    const main = files("main copy", {
      ".git/HEAD": "ref: refs/heads/main\n",
      ".git/packed-refs": `# pack-refs with: peeled\n${"b".repeat(40)} refs/heads/a/topic\n${commit} refs/heads/topic\n`,
      ".git/worktrees/wt/HEAD": "ref: refs/heads/topic\n",
      ".git/worktrees/wt/commondir": "../..\n",
    });
    const worktree = files("wt", { ".git": `gitdir: ${join(main, ".git/worktrees/wt")}\n` });
    expect(projectOf(worktree)).toEqual({ project: "main copy", branch: "topic", commit });
  });
});

describe("the log of a run", () => {
  test("is cut at its limit with one line, in the middle of what came", () => {
    const path = join(folder, "1.log");
    const trouble: string[] = [];
    const log = new RunLog(path, (why) => trouble.push(why), 10);
    for (const text of ["12345", "67890abc", "more"]) log.write(Buffer.from(text));
    log.close();
    expect(readFileSync(path, "utf8")).toMatch(/^1234567890\n\[kirokiu: the log is cut here, at .* MB\. The run went on\.\]\n$/);
    expect(trouble).toEqual([]);
  });

  test("tells its trouble once, and never throws", () => {
    // A disk that is full, where the system has one to try with.
    const path = process.platform === "linux" ? "/dev/full" : join(folder, "no such folder/1.log");
    const trouble: string[] = [];
    const log = new RunLog(path, (why) => trouble.push(why));
    for (let i = 0; i < 3; i++) log.write(Buffer.from("text"));
    log.close();
    expect(trouble).toHaveLength(1);
  });
});

test("a program is found in PATH and by its path, never in the working folder by its name", () => {
  const ending = onWindows ? ".exe" : "";
  const root = files("programs", { [`one/tool${ending}`]: "", [`two/tool${ending}`]: "", "one/tool.txt": "" });
  const PATH = [join(root, "none"), join(root, "two"), join(root, "one")].join(onWindows ? ";" : ":");
  expect(findProgram(["tool", "a"], { PATH })).toEqual({ path: join(root, `two/tool${ending}`), words: ["tool", "a"] });
  expect(findProgram([join(root, "one/tool")], { PATH }).path).toBe(join(root, `one/tool${ending}`));
  for (const name of ["package.json", "", "one"]) expect(() => findProgram([name], { PATH })).toThrow("There is no program");
});
