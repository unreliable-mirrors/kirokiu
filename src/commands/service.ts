import { defineCommand } from "../command.ts";
import { exitCodes, KirokiuError } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { findService, NoAnswer } from "../service/client.ts";
import { stopService } from "../service/stop.ts";

const notRunning = "The service isn't running. The next command that needs it starts it.";

export default defineCommand({
  name: "service",
  summary: "looks at the service, or stops it: runs go on",
  details: `status ends with 0 if the service runs, also if it is too busy to answer, and with 1 if not.
stop waits up to 30 seconds for a busy service, and then ends it by force.`,
  args: [{ name: "action", type: ["status", "stop"] }],
  run: ({ args }) => (args[0] === "stop" ? stop() : status()),
});

async function status(): Promise<number> {
  const service = findService();
  if (!service) {
    console.log(notRunning);
    return exitCodes.failed;
  }
  const answer = await service.status().catch((error: Error) => error);
  if (answer instanceof NoAnswer) {
    console.log(`The service is there (process ${service.pid}), but is busy or hangs: ${answer.message}.
Runs go on. If it stays like this, a person can end it: kirokiu service stop.`);
    return 0;
  }
  if (answer instanceof Error) {
    throw new KirokiuError(`The service is there (process ${service.pid}), but can't be asked: ${answer.message}`);
  }
  const { pid, version, startedAt, running, waiting, beginning } = answer;
  console.log(`The service runs: version ${version}, process ${pid}, port ${service.port}
since ${new Date(startedAt).toLocaleString("sv")}, in ${kirokiuHome()}
${count(running)} running, ${count(waiting)} waiting${beginning ? "\nIt has just begun, and grants nothing for its first 10 seconds." : ""}`);
  return 0;
}

const count = (runs: number) => (runs === 1 ? "1 run" : `${runs} runs`);

async function stop(): Promise<number> {
  const service = findService();
  if (!service) {
    console.log(notRunning);
    return 0;
  }
  const { runs, forced } = await stopService(service, kirokiuHome(), console.error);
  console.log(forced === null ? "The service has stopped." : `The service was ended by force (process ${service.pid}): ${forced}.`);
  if (!runs) console.log("Runs go on, and will start it again in a moment.");
  else if (runs.running + runs.waiting > 0) {
    console.log(`${count(runs.running)} running and ${count(runs.waiting)} waiting go on, and will start it again in a moment.`);
  }
  return 0;
}
