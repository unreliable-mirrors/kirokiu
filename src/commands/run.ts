import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";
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
  run({ command }) {
    // Until it can run the command, it shows what arrived. The tests of the installed command read this line.
    throw new NotBuiltYet("run", 5, `\nNothing was run. The command was: ${JSON.stringify(command)}`);
  },
});
