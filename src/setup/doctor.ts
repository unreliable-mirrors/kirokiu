// What `kirokiu doctor` looks at. It changes nothing and starts no service. Each finding says how to repair it, in
// words that an agent can follow. What only a person should do, such as changing the user's settings, says so.

import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { engines } from "../../package.json";
import { defaultConfig, loadConfig } from "../config.ts";
import { findProjectFile, parseProject, projectFiles } from "../hook/kirokiu-hook.ts";
import { whyNotAwake } from "../platform/awake.ts";
import { endsRequestsOnBattery } from "../platform/power.ts";
import { priorityOf } from "../platform/priority.ts";
import { isOpenToOthers } from "../platform/rights.ts";
import { otherOlderFolder } from "../service/bridge.ts";
import { findService } from "../service/client.ts";
import { readPause, readStartError, serviceLogFile } from "../service/files.ts";
import type { QueueView } from "../service/protocol.ts";
import { olderTroubles } from "../words.ts";
import { copyPath, hookName, isCurrent, rulesName } from "./copies.ts";
import { callsRight, coversShells, findHooks, hookEvents, isStart } from "./hook-entry.ts";
import { configFile, memoryFile, settingsFile, type Places } from "./places.ts";
import { concernsAll, settingsIn } from "./plan.ts";
import { findImports, leadsHome } from "./rules-import.ts";
import { readTextFile } from "./text-file.ts";

export interface Finding {
  /** `note` is worth knowing, and nothing has to be done. */
  state: "right" | "wrong" | "note";
  what: string;
  repair?: string;
}

const right = (what: string): Finding => ({ state: "right", what });
const note = (what: string, repair?: string): Finding => ({ state: "note", what, ...(repair && { repair }) });
const wrong = (what: string, repair: string): Finding => ({ state: "wrong", what, repair });

/** It keeps what the user chose. */
const bySetup = (places: Places, forAll = concernsAll(places)) =>
  `Ask the user to call kirokiu setup${forAll ? " --all-projects" : ""} in a terminal. It shows each change and asks`;

/** `folder` is where doctor was called: its kirokiu.json is looked at too. */
export async function examine(places: Places, folder: string, env: Record<string, string | undefined> = process.env): Promise<Finding[]> {
  const checks: [string, () => Finding[] | Promise<Finding[]>][] = [
    ["Bun", () => bun(env)],
    ["PATH", () => inPath(env)],
    ["kirokiu's folder", () => home(places)],
    ["The service", () => service(places)],
    ["The pause", () => pause(places)],
    ["Staying awake", () => awake(places)],
    ["The rules", () => rules(places)],
    ["The hook", () => hook(places, folder, env)],
    ["The bridge", () => bridge(places)],
    ["kirokiu.json", () => project(places, folder)],
  ];
  const findings: Finding[] = [];
  for (const [name, check] of checks) {
    try {
      findings.push(...(await check()));
    } catch (error) {
      findings.push(wrong(`${name}: ${(error as Error).message}`, "Repair what it says, and call kirokiu doctor again"));
    }
  }
  return findings;
}

const needed = engines.bun.replace(/^>=/, "");
const update = "Ask the user to update it: bun upgrade";

/** What starts kirokiu is the Bun in PATH, which may be another one than that of the user's own terminal. */
function bun(env: Record<string, string | undefined>): Finding[] {
  const path = Bun.which("bun", { PATH: env.PATH ?? "" });
  if (!path) return [wrong("Bun isn't in PATH", `Put its folder into PATH: ${dirname(process.execPath)}`)];
  const { stdout } = Bun.spawnSync([path, "--version"], { env, windowsHide: true, timeout: 10_000, stderr: "ignore" });
  const version = stdout.toString().trim();
  if (!/^\d+\.\d+/.test(version)) return [wrong(`The Bun in PATH doesn't say its version: ${path}`, update)];
  const isNew = Bun.semver.order(version, needed) >= 0;
  return [isNew ? right(`Bun ${version}, and ${needed} or newer is needed`) : wrong(`Bun ${version} in ${path} is too old: ${needed} or newer is needed`, update)];
}

function inPath(env: Record<string, string | undefined>): Finding[] {
  const path = Bun.which("kirokiu", { PATH: env.PATH ?? "" });
  if (path) return [right(`kirokiu is in PATH: ${path}`)];
  return [
    wrong(
      "kirokiu isn't in PATH here, so the scripts of projects don't find it",
      "If it isn't installed: bun install -g github:unreliable-mirrors/kirokiu. Otherwise put the folder that `bun pm bin -g` prints into PATH, and start Claude Code again",
    ),
  ];
}

function home({ home }: Places): Finding[] {
  if (!existsSync(home)) return [note(`${home} isn't there yet. The first run makes it`)];
  try {
    accessSync(home, constants.R_OK | constants.W_OK);
  } catch {
    return [wrong(`${home} can't be read and written`, "Give it back to your user")];
  }
  const isOpen = process.platform === "win32" ? isOpenToOthers(home) : (statSync(home).mode & 0o077) !== 0;
  if (!isOpen) return [right(`Only you can read ${home}`)];
  const repair =
    process.platform === "win32"
      ? `icacls "${home}" /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F" (in cmd)`
      : `chmod 700 "${home}"`;
  return [wrong(`Others on this computer can read ${home}, and with it the token of the service and the logs`, repair)];
}

async function service(places: Places): Promise<Finding[]> {
  // Its mistakes are explained by the message, and without it nothing starts.
  let port = defaultConfig.port;
  const findings: Finding[] = [];
  try {
    port = loadConfig(places.home).port;
  } catch (error) {
    findings.push(wrong((error as Error).message, `Correct ${configFile(places)}. Until then no service starts`));
  }
  const running = findService(places.home);
  if (running) {
    const status = await running.status().catch((error: Error) => error);
    if (status instanceof Error) {
      return [...findings, wrong(`The service (process ${running.pid}) doesn't answer: ${status.message}`, `Look into ${serviceLogFile(places.home)}. If nothing there helps, ask the user to run kirokiu service stop, which ends it by force if it must: runs go on, and the next command starts a new service`)];
    }
    findings.push(right(`The service runs: version ${status.version}, process ${running.pid}, port ${running.port}`));
    if (running.port !== port) findings.push(note(`config.json says port ${port} by now`, "kirokiu service stop, and the next command starts it there"));
    if ((priorityOf(running.pid) ?? 0) > 0) {
      findings.push(note("The service has a lower priority than ordinary programs, as a run or something like it has started it. It may answer late while the computer is busy", "kirokiu service stop, and then kirokiu queue outside of any run"));
    }
    return findings;
  }
  const error = readStartError(places.home);
  const code = await tryPort(port);
  if (code) {
    findings.push(
      wrong(
        `Port ${port} can't be used (${code}): another program has it, or the system keeps it`,
        `Give kirokiu another port in ${configFile(places)}: { "port": ${port + 1} }`,
      ),
    );
  } else if (error) {
    findings.push(wrong(`The service couldn't start the last time: ${error.message}`, `If that is still so, repair it. More may be in ${serviceLogFile(places.home)}. This message goes away once a run has started the service`));
  }
  if (findings.length === 0) findings.push(right(`The service isn't running, and port ${port} is free. The next run starts it`));
  return findings;
}

/** It holds over a restart, so it may be from long ago, and a run that waits for it looks as if something were wrong. */
function pause({ home }: Places): Finding[] {
  const since = readPause(home);
  return since === null ? [] : [note(`A person has paused the queue, at ${new Date(since).toLocaleString("sv")}: nothing new starts`, "If the user doesn't know of it: kirokiu open, and there \"Let it go on\"")];
}

/** Why it can't be listened on, or null. It is free again at once. */
function tryPort(port: number): Promise<string | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => server.close(() => resolve(null)));
  });
}

/** It asks the system as the service does, and takes it back at once. */
function awake(places: Places): Finding[] {
  let isOn: boolean;
  try {
    isOn = loadConfig(places.home).keepAwake;
  } catch {
    // Said already.
    return [];
  }
  if (!isOn) return [note("The computer may go to sleep during a run: keepAwake is off in config.json")];
  const trouble = whyNotAwake("kirokiu doctor: only a try");
  if (trouble) return [note(`The computer may go to sleep during a run, as the system doesn't let kirokiu prevent it: ${trouble}`)];
  if (process.platform === "linux") {
    return [note("While something runs, logind doesn't send the computer to sleep by itself. GNOME and KDE decide on their own, and may do it", "If this computer has such a desktop, and is to work on while nobody is there, ask the user to turn off its automatic suspend")];
  }
  const limit = endsRequestsOnBattery() ? ". On battery Windows allows that only for 5 minutes longer than usual" : "";
  return [right(`While something runs, the computer doesn't go to sleep by itself${limit}`)];
}

function rules(places: Places): Finding[] {
  const path = memoryFile(places);
  const imports = findImports(readTextFile(path).text ?? "", places.claude);
  if (imports.length > 0 && !imports.some((each) => leadsHome(each, places.home))) {
    return [wrong(`${path} imports the rules from ${imports[0]!.path}, and not from ${places.home}`, bySetup(places, true))];
  }
  const settings = settingsFile(places);
  let starts;
  try {
    starts = findHooks(settingsIn(readTextFile(settings))).filter(isStart);
  } catch {
    // The look at the hook says it.
    return [];
  }
  const missing = hookEvents.filter((event) => event !== "PreToolUse" && !starts.some((each) => each.event === event));
  if (imports.length === 0 && missing.length > 0) {
    return [wrong(`${settings} has no hook of kirokiu for ${missing.join(" and ")}, so agents don't get the rules`, bySetup(places))];
  }
  if (!isCurrent(places.home, rulesName)) return [stale(places, rulesName)];
  if (imports.length > 0 && starts.length > 0) {
    return [wrong(`Agents get the rules twice: ${path} imports them, and the hook in ${settings} gives them too`, "Ask the user which projects kirokiu is for, and to call kirokiu setup for those with a kirokiu.json, or kirokiu setup --all-projects")];
  }
  if (imports.length > 0) return [right(`Agents get the rules in every project, as ${path} imports them. For only those with a kirokiu.json: kirokiu setup`)];
  return [right("Agents get the rules only in projects with a kirokiu.json. For every project: kirokiu setup --all-projects")];
}

const stale = (places: Places, name: typeof rulesName | typeof hookName) =>
  wrong(`${copyPath(places.home, name)} is missing, or not of this version`, bySetup(places));

async function hook(places: Places, folder: string, env: Record<string, string | undefined>): Promise<Finding[]> {
  const path = settingsFile(places);
  const settings = settingsIn(readTextFile(path));
  const all = findHooks(settings);
  const found = all.filter((each) => !isStart(each));
  if (found.length === 0) return [wrong(`${path} has no hook of kirokiu for PreToolUse, so nothing stops a heavy command outside it`, bySetup(places))];
  const isRight = (event: string) => all.some((each) => each.event === event && callsRight(each, places.home));
  const ours = found.find((each) => callsRight(each, places.home));
  if (!ours || !all.every(({ event }) => isRight(event))) {
    return [wrong(`The hook in ${path} calls a Bun or a file that isn't the one of this kirokiu`, bySetup(places))];
  }
  if (settings.disableAllHooks === true) return [wrong(`"disableAllHooks" in ${path} turns off the hook too`, "Ask the user whether that is still wanted")];
  if (!coversShells(ours.matcher)) {
    return [wrong(`The hook in ${path} has the matcher ${JSON.stringify(ours.matcher)}, which leaves out Bash or PowerShell`, 'Ask the user to make it "Bash|PowerShell"')];
  }
  if (!isCurrent(places.home, hookName)) return [stale(places, hookName)];
  if (!isCurrent(places.home, rulesName)) return [];
  const handler = ours.handler as { command: string; args: string[] };
  const takesPart = all.some(isStart) && projectFiles(folder).length > 0;
  return Promise.all([tryHook(handler, folder, env), ...(takesPart ? [tryStart(handler, folder, env)] : [])]);
}

/** Calls it as Claude Code does, as on no CI and outside of any run. */
async function callHook({ command, args }: { command: string; args: string[] }, input: object, env: Record<string, string | undefined>) {
  const began = performance.now();
  const called = Bun.spawn([command, ...args], {
    stdin: Buffer.from(JSON.stringify(input)),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...env, CI: "", KIROKIU_RUN: "" },
    windowsHide: true,
    timeout: 10_000,
  });
  const [stdout, stderr, exitCode] = await Promise.all([called.stdout.text(), called.stderr.text(), called.exited]);
  const why = stderr.trim().split("\n").at(-1) || (exitCode === 0 ? "" : `exit code ${exitCode}`);
  return { stdout, why, ms: Math.round(performance.now() - began) };
}

const repairHook = "If that names a file of this project, such as bunfig.toml, the mistake is there. Otherwise update kirokiu";

/** With a command that is never heavy. */
async function tryHook(handler: { command: string; args: string[] }, cwd: string, env: Record<string, string | undefined>): Promise<Finding> {
  const { stdout, why, ms } = await callHook(handler, { tool_name: "Bash", tool_input: { command: "true" }, cwd }, env);
  if (!stdout && !why) return right(`The hook works, and answered in ${ms} ms`);
  return wrong(`The hook fails, so it stops nothing: ${why || "it answers a light command"}`, repairHook);
}

/** As a session that starts here. */
async function tryStart(handler: { command: string; args: string[] }, cwd: string, env: Record<string, string | undefined>): Promise<Finding> {
  const { stdout, why } = await callHook(handler, { hook_event_name: "SessionStart", cwd }, env);
  if (stdout.includes('"additionalContext"') && !why) return right("An agent that starts here gets the rules from the hook");
  return wrong(`An agent that starts here doesn't get the rules from the hook: ${why || "it says nothing"}`, repairHook);
}

async function bridge(places: Places): Promise<Finding[]> {
  let isOn: boolean;
  try {
    isOn = loadConfig(places.home).bridge;
  } catch {
    // Said already.
    return [];
  }
  const hasOlder = existsSync(places.older);
  if (!isOn) {
    if (!hasOlder) return [right("The bridge is off, and there is no older queue")];
    return [note(`The bridge is off, but the folder of an older queue is there: ${places.older}`, "If a project still uses it, ask the user to call kirokiu setup, which offers the bridge")];
  }
  const running = findService(places.home);
  if (!running) return [right("The bridge is on")];
  return bridgeOf(await running.queue());
}

export function bridgeOf({ older }: Pick<QueueView, "older">, elsewhere = older ? otherOlderFolder(older.folder) : null): Finding[] {
  if (!older) return [wrong("The bridge is on, but the service started before that", "kirokiu service stop: the next command starts it again, and runs go on")];
  const repair =
    elsewhere === null
      ? `Repair the folder ${older.folder}: your user has to be able to write there`
      : "Start all projects with the same temporary folder (TEMP or TMPDIR). Then kirokiu service stop";
  const troubles = olderTroubles(older, elsewhere);
  if (troubles.length === 0) return [right(`The bridge is on: ${older.places === 1 ? "1 place" : `${older.places} places`} in ${older.folder}`)];
  return troubles.map((trouble) => wrong(trouble, repair));
}

function project(places: Places, folder: string): Finding[] {
  const file = findProjectFile(folder);
  if (!file) {
    const below = projectFiles(folder);
    if (below.length > 0) return [note(`This folder has no kirokiu.json of its own, but projects in it take part: ${below.map(dirname).join(", ")}`)];
    const rest = concernsAll(places) ? "The hook stops nothing here, but agents get the rules, as in every project" : "Agents don't get the rules here, and the hook stops nothing";
    return [note(`This project doesn't take part, as it has no kirokiu.json. ${rest}`)];
  }
  const { heavy, mistakes } = parseProject(readFileSync(file, "utf8"));
  const scripts = scriptsOf(dirname(file));
  for (const { written, words } of heavy) {
    const script = scripts[words.at(-1)!];
    if (words[1] === "run" && typeof script === "string" && /\bkirokiu (run|hold)\b/.test(script)) {
      mistakes.push(`${JSON.stringify(written)} asks for its turn by itself (see package.json), so it doesn't belong in the list`);
    }
  }
  if (mistakes.length === 0) return [right(`This project takes part, by ${file}: ${heavy.length === 1 ? "1 heavy command" : `${heavy.length} heavy commands`}`)];
  return mistakes.map((mistake) => wrong(`${file}: ${mistake}`, "Correct it there"));
}

function scriptsOf(folder: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).scripts ?? {};
  } catch {
    return {};
  }
}
