// Who asks for a run, as the dashboard shows it. Only the name of the agent is ever taken from the environment: what
// else is there, such as the number of a session or a token, is nobody's business.

import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

type Env = Record<string, string | undefined>;

/** What agents set for the commands that they start. Only those that say "an agent", and not "its terminal". */
const signs: readonly (readonly [variable: string, agent: string])[] = [
  ["CODEX_THREAD_ID", "Codex"],
  ["GEMINI_CLI", "Gemini CLI"],
  ["CURSOR_AGENT", "Cursor"],
  ["COPILOT_CLI", "GitHub Copilot"],
  ["OPENCODE", "OpenCode"],
  // After the others, as those may have been started from it.
  ["CLAUDECODE", "Claude Code"],
];

const longest = 60;

/** `--by`, or else the agent, or else the folder of the worktree. */
export function requesterOf(by: string | undefined, env: Env = process.env, folder = process.cwd()): string {
  return short(by ?? "") || agentOf(env) || short(worktreeOf(folder));
}

function agentOf(env: Env): string | undefined {
  const sign = signs.find(([variable]) => env[variable]);
  if (sign) return sign[1];
  // Any agent may name itself here, such as `some-agent_1-2-3_agent`. Something else than a name isn't shown.
  const name = env.AI_AGENT?.trim().split(/[_@/]/)[0]!;
  return name && /^[a-z][a-z .-]{1,30}$/i.test(name) ? name : undefined;
}

/** The folder with `.git` in it, or else this one. */
function worktreeOf(from: string): string {
  const start = resolve(from);
  for (let folder = start; ; folder = dirname(folder)) {
    if (existsSync(join(folder, ".git"))) return basename(folder) || folder;
    if (dirname(folder) === folder) return basename(start) || start;
  }
}

function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > longest ? `${line.slice(0, longest - 1)}…` : line;
}
