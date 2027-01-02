// The service as a whole: what it opens when it starts, in which order, and how it ends.

import { randomBytes } from "node:crypto";
import { availableParallelism } from "node:os";
import { loadConfig, type Config } from "../config.ts";
import { KirokiuError } from "../errors.ts";
import { endLeftovers } from "../platform/leftovers.ts";
import { freeMemoryGiB } from "../platform/memory.ts";
import { readPower, type Power } from "../platform/power.ts";
import { priorityOf } from "../platform/priority.ts";
import { isGone, lives, thisProcess } from "../platform/process.ts";
import type { Computer } from "../scheduler/types.ts";
import { refreshCopies } from "../setup/copies.ts";
import { Awake } from "./awake.ts";
import { Bridge, usualBridge, type BridgeSettings } from "./bridge.ts";
import { answers } from "./client.ts";
import { learnedCosts } from "./costs.ts";
import { Dashboard } from "./dashboard.ts";
import { Store } from "./database.ts";
import * as files from "./files.ts";
import { takeLock } from "./lock.ts";
import type { Log } from "./log.ts";
import { protocol } from "./protocol.ts";
import { makeRecorder } from "./recorder.ts";
import { highestLogged, removeOldLogs } from "./run-logs.ts";
import { guard, openServer, type Desk, type OpenServer } from "./server.ts";
import { Turns } from "./turns.ts";
import { answerTo, ownHello, readInstallation } from "./version.ts";

/** Only tests give others, from a script of their own. Nothing that a user can set reaches this. */
export interface Surroundings {
  /** How long a new service grants nothing, so that the runners of the last one can come back. */
  beginningMs: number;
  /** How often it looks at everything again. */
  tickMs: number;
  computer(): Computer;
  /** Where the older queue is, or null if the bridge is off. */
  bridge(config: Config): BridgeSettings | null;
  /** Of the battery, or null without one. */
  power(): Promise<Power | null>;
}

const usual: Surroundings = {
  beginningMs: 10_000,
  tickMs: 2_000,
  computer: () => ({ processors: availableParallelism(), freeMemoryGiB: freeMemoryGiB() }),
  bridge: usualBridge,
  power: readPower,
};

const day = 24 * 60 * 60 * 1000;

/** Runs until somebody stops it. Returns at once if another one runs already. */
export async function runService(home: string, log: Log, surroundings = usual): Promise<void> {
  const { beginningMs, tickMs, computer } = surroundings;
  const installation = readInstallation();
  const unlock = await lockUnlessOther(home);
  if (!unlock) return;

  // From here on it is the only one.
  guard(log, () => refreshCopies(home));
  const config = loadConfig(home);
  const logs = files.logsFolder(home);
  const store = new Store(files.databaseFile(home), highestLogged(logs));
  const older = surroundings.bridge(config);
  if (older) log(`The bridge is on: ${older.places} places of the older queue in ${older.folder}`);
  const turns = new Turns({
    store,
    config,
    costs: learnedCosts(config, store),
    now: Date.now,
    computer,
    lives,
    endLeftovers: (run) => endLeftovers(run, home),
    bridge: older && new Bridge(older, { now: Date.now, lives, isGone, log }),
    pause: { read: () => files.readPause(home), write: (since) => files.writePause(home, since) },
    log,
  });

  const ended = Promise.withResolvers<string>();
  const startedAt = Date.now();
  const token = randomBytes(32).toString("hex");
  const { port } = config;
  const dashboard = new Dashboard({ port, token, config, store, turns, logs, version: ownHello.version, now: Date.now, log });
  const server = await openOnPort({
    port,
    token,
    turns,
    pages: dashboard.pages,
    log,
    status: () => ({
      pid: process.pid,
      version: ownHello.version,
      protocol,
      startedAt,
      running: turns.count("running"),
      waiting: turns.count("waiting"),
      beginning: turns.beginning,
    }),
    welcome: (hello) => ({ answer: answerTo(hello, ownHello, () => readInstallation() !== installation) }),
    end: ended.resolve,
  });
  files.writeServiceInfo(home, { ...thisProcess(), port: config.port, version: ownHello.version, token });
  files.removeStartError(home);
  log(`Started: version ${ownHello.version}, port ${config.port}`);
  if ((priorityOf(process.pid) ?? 0) > 0) {
    log("It has a lower priority than ordinary programs, as a program with a lower one started it, such as a run, and the system doesn't let it go back");
  }

  let cleanedAt = 0;
  const clean = () => {
    if (Date.now() - cleanedAt < day) return;
    cleanedAt = Date.now();
    store.removeOld(cleanedAt);
    removeOldLogs(logs, config.keepLogsDays, cleanedAt, turns.ids);
  };
  const record = makeRecorder(store, () => ({ running: turns.count("running"), waiting: turns.count("waiting") }));
  const awake = config.keepAwake ? new Awake({ power: surroundings.power, log }) : null;
  const beginning = setTimeout(() => guard(log, () => turns.begin()), beginningMs);
  const tick = setInterval(() => {
    guard(log, () => turns.check());
    guard(log, () => turns.schedule());
    void awake?.look(turns.count("running") > 0);
    guard(log, () => dashboard.tick(record()));
    guard(log, clean);
    // It would keep the port, and no other service could start.
    guard(log, () => files.hasServiceInfo(home) || ended.resolve("its folder or its service.json was deleted"));
  }, tickMs);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => ended.resolve(signal));

  log(`Ends: ${await ended.promise}`);
  clearTimeout(beginning);
  clearInterval(tick);
  turns.stop();
  await server.close();
  files.removeServiceInfo(home);
  store.close();
  // Last of all, so that the next one finds the port and the database free.
  unlock();
}

/** Takes the lock, or returns null if a service runs. The one before may still be ending: then this waits for it. */
async function lockUnlessOther(home: string): Promise<(() => void) | null> {
  const giveUpAt = Date.now() + 8_000;
  for (;;) {
    const unlock = takeLock(home);
    if (unlock) return unlock;
    const other = files.readLiveService(home);
    if (other && (await answers(other))) return null;
    if (Date.now() > giveUpAt) {
      const who = other ? `process ${other.pid}` : "another process";
      throw new KirokiuError(`A service is there already (${who}), but it doesn't answer. A person can end it: kirokiu service stop`);
    }
    await Bun.sleep(50);
  }
}

async function openOnPort(desk: Desk): Promise<OpenServer> {
  // The system may need a moment to free the port of a service that was killed.
  const giveUpAt = Date.now() + 2_000;
  for (;;) {
    try {
      return openServer(desk);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      if (Date.now() > giveUpAt) {
        throw new KirokiuError(
          `Another program uses port ${desk.port} on this computer. Stop it, or give kirokiu another port in config.json: { "port": ${desk.port + 1} }`,
        );
      }
      await Bun.sleep(100);
    }
  }
}
