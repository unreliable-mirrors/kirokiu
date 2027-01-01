import { defineCommand } from "../command.ts";
import { exitCodes, KirokiuError } from "../errors.ts";
import { kirokiuHome } from "../home.ts";
import { findService, type Service } from "../service/client.ts";

const notRunning = "The service isn't running. The next command that needs it starts it.";

export default defineCommand({
  name: "service",
  summary: "looks at the service, or stops it: runs go on",
  details: "status ends with 0 if the service runs, and with 1 if not.",
  args: [{ name: "action", type: ["status", "stop"] }],
  run: ({ args }) => (args[0] === "stop" ? stop() : status()),
});

async function status(): Promise<number> {
  const service = findService();
  if (!service) {
    console.log(notRunning);
    return exitCodes.failed;
  }
  const { pid, version, startedAt, running, waiting, beginning } = await ask(service, service.status());
  console.log(`The service runs: version ${version}, process ${pid}, port ${service.port}
since ${new Date(startedAt).toLocaleString("sv")}, in ${kirokiuHome()}
${count(running)} running, ${count(waiting)} waiting${beginning ? "\nIt has just begun, and grants nothing for its first 10 seconds." : ""}`);
  return 0;
}

function ask<Answer>(service: Service, answer: Promise<Answer>): Promise<Answer> {
  return answer.catch((error: Error) => {
    throw new KirokiuError(`The service is there (process ${service.pid}), but doesn't answer: ${error.message}`);
  });
}

const count = (runs: number) => (runs === 1 ? "1 run" : `${runs} runs`);

async function stop(): Promise<number> {
  const service = findService();
  if (!service) {
    console.log(notRunning);
    return 0;
  }
  const { running, waiting } = await ask(service, service.status());
  await ask(service, service.stop());
  const giveUpAt = Date.now() + 10_000;
  while (findService()?.pid === service.pid) {
    if (Date.now() > giveUpAt) throw new KirokiuError(`The service was told to stop, but process ${service.pid} is still there`);
    await Bun.sleep(50);
  }
  console.log("The service has stopped.");
  if (running + waiting > 0) {
    console.log(`${count(running)} running and ${count(waiting)} waiting go on, and will start it again in a moment.`);
  }
  return 0;
}
