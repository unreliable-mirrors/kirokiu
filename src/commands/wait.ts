import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";

export default defineCommand({
  name: "wait",
  summary: "ends when a run does, with its exit code",
  args: [{ name: "id", type: "id" }],
  run() {
    throw new NotBuiltYet("wait", 6);
  },
});
