// The life of a run: it waits for its turn, runs, and ends with the exit code of its command.

import { writeSync } from "node:fs";
import { exitCodes, KirokiuError } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { exitWith } from "../platform/exit.ts";
import { makeTree } from "../platform/make-tree.ts";
import { findProgram, type Program } from "../platform/program.ts";
import { whenShimEnds } from "../platform/shim.ts";
import type { Started, Tree } from "../platform/tree.ts";
import type { Kind, RunId } from "../scheduler/types.ts";
import { runLogFile } from "../service/files.ts";
import { Turn } from "../service/turn.ts";
import { RunLog } from "./log.ts";
import { measure } from "./measure.ts";
import { Output } from "./output.ts";
import { projectOf } from "./project.ts";
import { requesterOf } from "./requester.ts";
import { Stop, stoppedByPerson } from "./stop.ts";
import { makeWaitingLines } from "./waiting.ts";

export interface Order {
  name: string;
  command: string[];
  kind: Kind;
  work?: number | undefined;
  by?: string | undefined;
}

/** When somebody stops it, this much may still be told to the service or printed. Who stops it won't wait for ever. */
export const stoppedMs = 1_000;

/** Windows shows Ctrl+C like this, if the command hears of it before this process. */
const endedByCtrlC = 0xc000013a;
/** Then this process is about to hear of it too, and only the signal says which of the two it was. */
const signalMs = 1_000;

/** Returns the exit code. The process has to end then: on Windows it is what ends the job. */
export async function run(order: Order): Promise<number> {
  const stop = new Stop();
  // As if this process had been ended by force itself.
  whenShimEnds(() => exitWith(exitCodes.failed));
  // Before it waits, maybe for an hour, and then doesn't find it.
  const program = findProgram(order.command);
  return isFree(process.env) ? runAtOnce(program, stop) : runInTurn(order, program, stop);
}

/**
 * Whether nobody has to be asked: it belongs to a run that has its turn, or the whole computer is there for it alone.
 * KIROKIU_RUN is believed as it is. What a run started is ended with it, so its mark doesn't outlive it.
 */
export function isFree({ KIROKIU_RUN, CI }: Record<string, string | undefined>): boolean {
  return Boolean(KIROKIU_RUN) || !["", "0", "false"].includes((CI ?? "").toLowerCase());
}

/**
 * Without a service, a number and a log. The output goes where ours goes, so that of a run inside another one is in
 * the log of the outer one. And what left the group is for the outer one to end, as all around has the same mark.
 */
async function runAtOnce(program: Program, stop: Stop): Promise<number> {
  const tree = makeTree(null);
  const { exitCode } = tree.start({ program, env: process.env, output: "pass" });
  return (await untilOver(tree, exitCode, stop)).exitCode;
}

async function runInTurn(order: Order, program: Program, stop: Stop): Promise<number> {
  const home = kirokiuHome();
  let tree: Tree | null = null;
  const turn = new Turn(
    {
      ...projectOf(process.cwd()),
      name: order.name,
      command: order.command,
      folder: process.cwd(),
      requester: requesterOf(order.by),
      kind: order.kind,
      work: order.work ?? null,
      hold: false,
    },
    {
      home,
      onWaiting: makeWaitingLines(say),
      onStop: () => stoppedByPerson(stop, say, "a person stopped this run on the dashboard"),
      aroundStart: (start) => (tree ? tree.aroundStart(start) : start()),
    },
  );

  const first = await Promise.race([turn.granted, stop.asked.then(() => null)]);
  if (first === null || stop.exitCode !== null) {
    await atMost(stoppedMs, turn.end({ result: "stopped", exitCode: null }));
    return stop.exitCode!;
  }

  const id: RunId = first;
  tree = makeTree({ run: id, home });
  const env = { ...process.env, KIROKIU_RUN: String(id), KIROKIU_HOME: home };
  let started: Started;
  try {
    started = tree.start({ program, env, output: "read" });
  } catch (error) {
    const exitCode = error instanceof KirokiuError ? error.exitCode : null;
    await turn.end({ result: "failed", exitCode });
    throw error;
  }

  const log = new RunLog(runLogFile(home, id), (why) => say(`the log of run ${id} can't be written, and the run goes on: ${why}`));
  const output = new Output((chunk) => log.write(chunk));
  output.pass(started.output, 1);
  output.pass(started.error, 2);
  const stopMeasuring = measure(tree, (use) => turn.report(use));

  const { exitCode, isStopped } = await untilOver(tree, started.exitCode, stop);
  stopMeasuring();
  const result = isStopped ? "stopped" : exitCode === 0 ? "passed" : "failed";
  // The turn is free as soon as the tree is gone, however slowly somebody reads the rest.
  const ended = turn.end({ result, exitCode });
  const rest = Promise.all([output.finish(), ended]);
  await (isStopped ? atMost(stoppedMs, rest) : Promise.race([rest, stop.asked]));
  log.close();
  return exitCode;
}

/** Until the command has ended or somebody stops it, and nothing of its tree is left. */
async function untilOver(tree: Tree, command: Promise<number>, stop: Stop): Promise<{ exitCode: number; isStopped: boolean }> {
  const ended = await Promise.race([command, stop.asked]);
  if (process.platform === "win32" && ended === endedByCtrlC) await atMost(signalMs, stop.asked);
  // Of the two, the signal says more. One that comes after this changes nothing any more.
  const exitCode = stop.exitCode ?? ended;
  const isStopped = stop.exitCode !== null || (process.platform === "win32" && ended === endedByCtrlC);
  await tree.end(isStopped);
  return { exitCode, isStopped };
}

export const atMost = (ms: number, what: Promise<unknown>) => Promise.race([what, Bun.sleep(ms)]);

/** For the person or agent that waits. Never on the output, which is the command's. */
export function say(line: string): void {
  try {
    writeSync(2, `kirokiu: ${line}\n`);
  } catch {
    // Nobody reads it.
  }
}
