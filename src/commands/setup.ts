import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";

export default defineCommand({
  name: "setup",
  summary: "prepares this computer, and asks before each change",
  run() {
    throw new NotBuiltYet("setup", 9);
  },
});
