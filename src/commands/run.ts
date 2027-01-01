import { defineCommand } from "../command.ts";
import { KirokiuError } from "../errors.ts";
import { exitWith } from "../platform/exit.ts";
import { run } from "../runner/run.ts";
import { turnOptions } from "./turn-options.ts";

export default defineCommand({
  name: "run",
  summary: "waits for a turn, runs the command, and ends with its exit code",
  details:
    "Everything after -- is the command, and reaches it untouched.\nUse the same name for the same work: kirokiu learns from it what the work costs.",
  args: [{ name: "name" }],
  options: {
    ...turnOptions,
    work: { type: "number", value: "N", help: "how much there is to do, such as the number of matches" },
    by: { type: "text", value: "WHO", help: "who asks for it" },
  },
  onlyOneOf: ["long", "alone"],
  takesCommand: true,
  async run({ args, options, command }) {
    const kind = options.alone ? "alone" : options.long ? "long" : "ordinary";
    const exitCode = await run({ name: args[0]!, command, kind, work: options.work, by: options.by }).catch((error) => {
      if (!(error instanceof KirokiuError)) throw error;
      // So that nobody takes it for a word of the command.
      console.error(`kirokiu: ${error.message}`);
      return error.exitCode;
    });
    // Nothing may hold it up now, and no code may be cut.
    return exitWith(exitCode);
  },
});
