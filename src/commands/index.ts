import type { Command } from "../command.ts";
import doctor from "./doctor.ts";
import hold from "./hold.ts";
import open from "./open.ts";
import queue from "./queue.ts";
import run from "./run.ts";
import service from "./service.ts";
import setup from "./setup.ts";
import sop from "./sop.ts";
import stats from "./stats.ts";
import tail from "./tail.ts";
import wait from "./wait.ts";

/** In the order of the help. */
export const commands: readonly Command[] = [run, hold, queue, tail, wait, stats, open, sop, setup, doctor, service];
