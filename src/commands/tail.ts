import { defineCommand } from "../command.ts";
import { exitCodes } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { exitWith } from "../platform/exit.ts";
import { lives } from "../platform/process.ts";
import { whenShimEnds } from "../platform/shim.ts";
import { LogReader } from "../runner/log-reader.ts";
import { writeAll } from "../runner/output.ts";
import { say } from "../runner/run.ts";
import { makeWaitingLines } from "../runner/waiting.ts";
import type { RunId } from "../scheduler/types.ts";
import { runLogFile } from "../service/files.ts";
import { followRun, isOver } from "../service/follow.ts";
import type { OneRun } from "../service/protocol.ts";
import { endInWords } from "../words.ts";

const lastLines = 50;
/** A progress bar may be one line of many MB. */
const mostBytes = 256 * 1024;
const lookEveryMs = 200;
/** How long the log of a run that is over may be silent while its runner is still there, held up by a slow reader. */
const silenceMs = 2_000;

export default defineCommand({
  name: "tail",
  summary: "follows the output of a run",
  details: `Prints the last ${lastLines} lines, and then what comes, until the run ends. For one that waits it says so, and goes on
once it starts. Kirokiu's own words are on the error output, and the last of them says how the run ended.
It ends with 0 if it has shown the output to its end, whatever the result: \`kirokiu wait <id>\` ends with that.
Otherwise with ${exitCodes.failed} if the run has no output to show, ${exitCodes.noRun} if there is no such run, and ${exitCodes.noService} if the service can't be asked.`,
  args: [{ name: "id", type: "id" }],
  options: {
    all: { type: "flag", help: `everything from its beginning, and not only the last ${lastLines} lines` },
  },
  async run({ args, options }) {
    whenShimEnds(() => exitWith(exitCodes.failed));
    // Nothing that still goes on here may hold up the end.
    return exitWith(await tail(Number(args[0]), options.all));
  },
});

async function tail(id: RunId, all: boolean): Promise<number> {
  const sayWaiting = makeWaitingLines(say);
  let run: OneRun | undefined;
  let trouble: unknown;
  const seen = Promise.withResolvers<void>();
  // Beside the output, which goes on while there is no service.
  followRun(id, (now) => {
    run = now;
    if (now.state === "waiting" && now.place !== null) sayWaiting({ ...now, place: now.place });
    seen.resolve();
  }).catch((error) => {
    trouble = error;
    seen.resolve();
  });
  await seen.promise;
  if (!run) throw trouble;
  if (run.hold) {
    say(`run ${id} is a hold: the program that called it does the work, and kirokiu has none of its output`);
    return exitCodes.failed;
  }

  const log = new LogReader(runLogFile(kirokiuHome(), id));
  let isBegun = all || run.state === "waiting";
  let changedAt = Date.now();
  let endsLine = true;
  for (;;) {
    // Before the log is read: what is there then is all.
    const isLast = isOver(run) && (!lives(run.runner) || Date.now() - changedAt > silenceMs);
    if (log.open()) {
      if (!isBegun && log.skipToLast(lastLines, mostBytes)) {
        say(`the last ${lastLines} lines are very long, and only their end is shown. With --all everything is`);
      }
      isBegun = true;
      for (let piece; (piece = log.read()); ) {
        // Nobody wants more.
        if (!(await writeAll(1, piece))) return 0;
        endsLine = piece.at(-1) === 10;
        changedAt = Date.now();
      }
    }
    if (isLast || trouble) break;
    await Bun.sleep(lookEveryMs);
  }
  if (!endsLine) process.stderr.write("\n");
  if (trouble) throw trouble;
  if (!isOver(run)) return exitCodes.failed;
  say(endInWords(run));
  if (log.open() || run.startedAt === null) return 0;
  say(`its output isn't there any more. It is deleted after some days: keepLogsDays in ${kirokiuHome()}`);
  return exitCodes.failed;
}
