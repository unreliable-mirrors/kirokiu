import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";

export default defineCommand({
  name: "stats",
  summary: "shows what each sort of run costs",
  args: [{ name: "name", optional: true }],
  run() {
    throw new NotBuiltYet("stats", 7);
  },
});
