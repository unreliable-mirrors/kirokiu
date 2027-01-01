import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";

export default defineCommand({
  name: "queue",
  summary: "shows who runs, who waits and why",
  options: {
    json: { type: "flag", help: "the same for programs" },
  },
  run() {
    throw new NotBuiltYet("queue", 6);
  },
});
