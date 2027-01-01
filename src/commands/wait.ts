import { defineCommand } from "../command.ts";
import { exitCodes } from "../errors.ts";
import { exitWith } from "../platform/exit.ts";
import { whenShimEnds } from "../platform/shim.ts";
import { say } from "../runner/run.ts";
import { followRun, type EndedRun } from "../service/follow.ts";
import { endInWords } from "../words.ts";

export default defineCommand({
  name: "wait",
  summary: "ends when a run does, with its exit code",
  details: `It prints nothing for a run that passed or failed. Otherwise it says what happened, and ends with:
  ${exitCodes.noRun}  there is no such run
  ${exitCodes.noService}  the service can't be asked
  ${exitCodes.noResult}  the run ended without an exit code: it gave up waiting, or it is lost
A run that was stopped has the code of its signal, such as 130 for Ctrl+C. A \`hold\` that let go counts as passed.`,
  args: [{ name: "id", type: "id" }],
  async run({ args }) {
    whenShimEnds(() => exitWith(exitCodes.failed));
    const run = await followRun(Number(args[0]));
    const code = codeOf(run);
    if (run.state === "stopped" || run.state === "lost" || code === exitCodes.noResult) say(endInWords(run));
    // No code may be cut.
    return exitWith(code);
  },
});

/** Only a run that passed ends with 0. */
export const codeOf = ({ state, exitCode }: Pick<EndedRun, "state" | "exitCode">): number =>
  state === "passed" ? 0 : exitCode || exitCodes.noResult;
