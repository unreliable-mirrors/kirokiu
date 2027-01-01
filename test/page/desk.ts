// A service in this process, over the real network, whose runs are only said to be there. The test is their runner.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../../src/config.ts";
import { ordinaryCosts } from "../../src/service/costs.ts";
import { Dashboard } from "../../src/service/dashboard.ts";
import { Store } from "../../src/service/database.ts";
import type { ServiceMessage } from "../../src/service/protocol.ts";
import { openServer } from "../../src/service/server.ts";
import { Turns } from "../../src/service/turns.ts";
import { request } from "../service/request.ts";
import { freePort } from "../service/world.ts";

export const token = "a".repeat(64);

export async function openDesk() {
  const port = await freePort();
  const logs = mkdtempSync(join(tmpdir(), "kirokiu pages "));
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const store = new Store(":memory:");
  const clock = { ahead: 0, now: () => Date.now() + clock.ahead };
  const turns = new Turns({
    store,
    config: defaultConfig,
    costs: ordinaryCosts(defaultConfig),
    now: clock.now,
    computer: () => ({ processors: 8, freeMemoryGiB: 64 }),
    lives: () => true,
    endLeftovers: () => true,
    log,
  });
  turns.begin();

  const { pages } = new Dashboard({ port, token, config: defaultConfig, store, turns, logs, version: "1.0.0", now: clock.now, log });
  const server = openServer({
    port,
    token,
    turns,
    pages,
    log,
    status: () => ({ pid: 1, version: "1.0.0", protocol: 1, startedAt: 0, running: 0, waiting: 0, beginning: false }),
    welcome: () => ({ answer: "welcome" }),
    end: () => {},
  });
  return {
    port,
    clock,
    turns,
    pages,
    store,
    logged,
    logOf: (id: number) => join(logs, `${id}.log`),
    run(name: string, given: Parameters<typeof request>[0] = {}) {
      const heard: ServiceMessage[] = [];
      const runner = { send: (message: ServiceMessage) => void heard.push(message) };
      const key = crypto.randomUUID();
      const process = { pid: 1, started: "then" };
      const askedAt = clock.now();
      const id = turns.ask(runner, { type: "ask", key, request: request({ name, ...given }), process, askedAt, id: null, grantedAt: null });
      return { id, heard, end: () => turns.end(runner, id, { result: "passed", exitCode: 0 }) };
    },
    close: () => server.close(),
    async [Symbol.asyncDispose]() {
      await server.close();
      rmSync(logs, { recursive: true, force: true });
    },
  };
}
