import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requesterOf } from "../../src/runner/requester.ts";

const folder = mkdtempSync(join(tmpdir(), "kirokiu-requester-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const worktree = join(folder, "game-issue-7");
mkdirSync(join(worktree, "src", "deep"), { recursive: true });
writeFileSync(join(worktree, ".git"), "gitdir: elsewhere");

test("who asks is --by, or else the agent, or else the folder of the worktree", () => {
  expect(requesterOf("the release", { CLAUDECODE: "1" }, worktree)).toBe("the release");
  expect(requesterOf(undefined, { CLAUDECODE: "1" }, worktree)).toBe("Claude Code");
  expect(requesterOf(undefined, {}, join(worktree, "src", "deep"))).toBe("game-issue-7");
});

test("each agent is known by what it sets, and another one by the name that it gives itself", () => {
  const of = (env: Record<string, string>) => requesterOf(undefined, env, worktree);
  expect(of({ CODEX_THREAD_ID: "0000-1111", CLAUDECODE: "1" })).toBe("Codex");
  expect(of({ GEMINI_CLI: "1" })).toBe("Gemini CLI");
  expect(of({ AI_AGENT: "claude-code_1-2-3_agent", CLAUDECODE: "1" })).toBe("Claude Code");
  expect(of({ AI_AGENT: "some-agent_1-2-3_agent" })).toBe("some-agent");
});

test("nothing that could be a secret or the number of a session is ever taken", () => {
  const secret = "sk-0123456789abcdef0123456789abcdef";
  const env = { CLAUDE_CODE_SESSION_ID: secret, CLAUDE_CODE_MESSAGING_TOKEN: secret, CODEX_THREAD_ID: secret, AI_AGENT: secret };
  expect(requesterOf(undefined, env, worktree)).toBe("Codex");
  expect(requesterOf(undefined, { AI_AGENT: secret }, worktree)).toBe("game-issue-7");
});

test("it stays one short line", () => {
  expect(requesterOf("  the\n release ", {}, worktree)).toBe("the release");
  expect(requesterOf("x".repeat(100), {}, worktree)).toHaveLength(60);
});
