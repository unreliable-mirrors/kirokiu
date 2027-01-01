import { defineCommand } from "../command.ts";
import { KirokiuError, UsageError } from "../errors.ts";
import { exitWith } from "../platform/exit.ts";
import { hold } from "../runner/hold.ts";
import { say } from "../runner/run.ts";
import { turnOptions } from "./turn-options.ts";

export default defineCommand({
  name: "hold",
  summary: "keeps a turn for a script that does its work itself",
  details: `Prints \`granted <id>\` when it has the turn, and keeps it until its input closes or its caller ends.
Closing the input while it waits gives the place back. The script sets KIROKIU_RUN=<id> for what it starts.
Inside another turn, and on CI, it grants at once: with the id of that turn, or with 0.
It ends with 0 if it had the turn and its input closed, and never stops what the script does.`,
  args: [{ name: "name" }],
  options: {
    ...turnOptions,
    pid: { type: "id", value: "PID", help: "the program that does the work, if it isn't the one that calls this" },
  },
  onlyOneOf: ["long", "alone"],
  async run({ args, options }) {
    const kind = options.alone ? "alone" : options.long ? "long" : "ordinary";
    const exitCode = await hold({ name: args[0]!, kind, pid: options.pid }).catch((error) => {
      if (!(error instanceof KirokiuError) || error instanceof UsageError) throw error;
      say(error.message);
      return error.exitCode;
    });
    // The input may still be open.
    return exitWith(exitCode);
  },
});
