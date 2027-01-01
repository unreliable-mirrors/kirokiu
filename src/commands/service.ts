import { defineCommand } from "../command.ts";
import { NotBuiltYet } from "../errors.ts";

export default defineCommand({
  name: "service",
  summary: "looks at the service, or stops it: runs go on",
  args: [{ name: "action", type: ["status", "stop"] }],
  run() {
    throw new NotBuiltYet("service", 4);
  },
});
