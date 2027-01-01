import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";
import { turnOptions } from "./turn-options.ts";

export default defineCommand({
  name: "hold",
  summary: "keeps a turn for a script that does its work itself",
  details:
    "Prints `granted <id>` when it has the turn, and keeps it until its input closes.\nThe script sets KIROKIU_RUN=<id> for what it starts.",
  args: [{ name: "name" }],
  options: {
    ...turnOptions,
    pid: { type: "id", value: "PID", help: "the program to measure, instead of the one that started this" },
  },
  onlyOneOf: ["long", "alone"],
  run() {
    throw new NotBuiltYet("hold", 6);
  },
});
