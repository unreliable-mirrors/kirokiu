// The life of a `hold`: it waits for a turn, says so, and keeps it for the program that called it. All that it knows
// of that program is its input, which closes when the program closes it or ends, and whether the program still lives.

import { writeSync } from "node:fs";
import { exitCodes, UsageError } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { findCaller, identify } from "../platform/caller.ts";
import { lives, type ProcessId } from "../platform/process.ts";
import { whenShimEnds } from "../platform/shim.ts";
import type { Kind } from "../scheduler/types.ts";
import { Turn } from "../service/turn.ts";
import { measureCaller } from "./measure-caller.ts";
import { projectOf } from "./project.ts";
import { requesterOf } from "./requester.ts";
import { atMost, isFree, say, stoppedMs } from "./run.ts";
import { Stop, stoppedByPerson } from "./stop.ts";
import { makeWaitingLines } from "./waiting.ts";

export interface HoldOrder {
  name: string;
  kind: Kind;
  /** The program that does the work, if it isn't the caller. */
  pid?: number | undefined;
}

/** What is printed on CI, where nobody gives out numbers. No run ever has it, and KIROKIU_RUN=0 counts as set. */
const noNumber = "0";

const lookEveryMs = 500;
/** How long a signal may take that reached the caller too. */
const signalMs = 1_000;
/** The same for an input that closes because the caller has ended. */
const inputMs = 2_000;

/** Returns the exit code. */
export async function hold({ name, kind, pid }: HoldOrder): Promise<number> {
  const stop = new Stop();
  const worker = pid === undefined ? findCaller() : identify(pid);
  if (pid !== undefined && !worker) throw new UsageError(`There is no process ${pid}`);
  let hasTurn = isFree(process.env);
  const over = untilOver(worker, stop, () => hasTurn);

  if (hasTurn) {
    // The number of the turn that this is a part of, so that what the caller starts is a part of it too.
    if (!grant(process.env.KIROKIU_RUN || noNumber)) return exitCodes.failed;
    return (await over) === "let go" ? 0 : (stop.exitCode ?? exitCodes.failed);
  }

  const home = kirokiuHome();
  let isGranted = false;
  const turn = new Turn(
    {
      ...projectOf(process.cwd()),
      name,
      // What the caller does isn't known.
      command: [],
      folder: process.cwd(),
      requester: requesterOf(undefined),
      kind,
      work: null,
      hold: true,
    },
    {
      home,
      onWaiting: makeWaitingLines(say),
      onStop: () =>
        stoppedByPerson(
          stop,
          say,
          isGranted
            ? "a person took this turn back on the dashboard. What goes on now does so outside the queue: stop it"
            : "a person took this place in the queue away on the dashboard. There is no turn",
        ),
    },
  );

  // If both are there, nobody is left who could use the turn.
  const early = await Promise.race([over, turn.granted.then(() => null)]);
  const id = early === null ? await turn.granted : null;
  isGranted = id !== null && grant(String(id));
  if (!isGranted) {
    await atMost(stoppedMs, turn.end({ result: "stopped", exitCode: null }));
    if (early === "let go") say("its input closed before it had a turn, so it gave up its place");
    return stop.exitCode ?? exitCodes.failed;
  }

  hasTurn = true;
  const stopMeasuring = worker ? measureCaller(worker.pid, (use) => turn.report(use)) : () => {};
  const how = await over;
  stopMeasuring();
  // Whether the work went well is between the caller and whoever called it.
  if (how === "let go") {
    await turn.end({ result: "passed", exitCode: null });
    return 0;
  }
  await atMost(stoppedMs, turn.end({ result: "stopped", exitCode: stop.exitCode }));
  return stop.exitCode ?? exitCodes.failed;
}

async function untilOver(worker: ProcessId | null, stop: Stop, hasTurn: () => boolean): Promise<"let go" | "stopped"> {
  const stopped = Promise.race([stop.asked, shimEnd()]).then(() => "stopped" as const);
  const letGo = inputEnd().then(() => "let go" as const);
  let first = await Promise.race([stopped, letGo, endOf(worker).then(() => "caller ended" as const)]);
  // Mostly its input closes with it. Which of the two is seen first is chance, and must not decide how the run counts.
  // One that still waits has no use for its place any more.
  if (first === "caller ended") first = hasTurn() ? await Promise.race([stopped, letGo, Bun.sleep(inputMs).then(() => "stopped" as const)]) : "stopped";
  if (first === "stopped") return first;
  // Ctrl+C reaches the caller too, and its end closes the input. That may be here before the signal is.
  await atMost(50, stop.asked);
  if (worker && !lives(worker)) await atMost(signalMs, stop.asked);
  return stop.exitCode === null ? "let go" : "stopped";
}

/** The only thing that is ever printed there. False if nobody can hear it. */
function grant(id: string): boolean {
  try {
    writeSync(1, `granted ${id}\n`);
    return true;
  } catch {
    return false;
  }
}

/** What comes is thrown away. An input that can't be read is a closed one. */
async function inputEnd(): Promise<void> {
  try {
    for await (const _ of Bun.stdin.stream());
  } catch {}
}

const shimEnd = () => new Promise<void>((resolve) => whenShimEnds(resolve));

/** Its input may stay open without it: whoever started the caller may have the other end. */
function endOf(worker: ProcessId | null): Promise<void> {
  return new Promise((resolve) => {
    if (!worker) return;
    const timer = setInterval(() => {
      if (lives(worker)) return;
      clearInterval(timer);
      resolve();
    }, lookEveryMs);
  });
}
