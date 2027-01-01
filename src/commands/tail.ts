import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";

export default defineCommand({
  name: "tail",
  summary: "follows the output of a run",
  args: [{ name: "id", type: "id" }],
  run() {
    throw new NotBuiltYet("tail", 6);
  },
});
