import { afterAll, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../../src/config.ts";
import { ordinaryCosts } from "../../src/service/costs.ts";
import { Store } from "../../src/service/database.ts";
import { maxMessageBytes, paths, readRunnerMessage } from "../../src/service/protocol.ts";
import { Dashboard } from "../../src/service/dashboard.ts";
import { openServer } from "../../src/service/server.ts";
import { Turns } from "../../src/service/turns.ts";
import { request } from "./request.ts";
import { freePort, until, World } from "./world.ts";

const token = "a".repeat(64);
const port = await freePort();
const store = new Store(":memory:");
const ends: string[] = [];
const logged: string[] = [];
const turns = new Turns({
  store,
  config: defaultConfig,
  costs: ordinaryCosts(defaultConfig),
  now: Date.now,
  computer: () => ({ processors: 8, freeMemoryGiB: 64 }),
  lives: () => true,
  endLeftovers: () => true,
  log: (message) => logged.push(message),
});
const log = (message: string) => void logged.push(message);
const server = openServer({
  port,
  token,
  turns,
  pages: new Dashboard({ port, token, config: defaultConfig, store, turns, logs: "", version: "1.0.0", now: Date.now, log }).pages,
  log,
  status: () => ({ pid: 1, version: "1.0.0", protocol: 1, startedAt: 0, running: 0, waiting: 0, beginning: false }),
  welcome: () => ({ answer: "welcome" }),
  end: (why) => ends.push(why),
});
afterAll(() => server.close());

/** Exactly these headers, which neither `fetch` nor a WebSocket would allow. Returns the status. */
function send(method: string, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
      socket.write(`${method} ${path} HTTP/1.1\r\n${lines.join("")}\r\n`);
    });
    socket.on("error", reject);
    socket.once("data", (data) => {
      resolve(Number(data.toString().split(" ")[1]));
      socket.destroy();
    });
  });
}

const right = { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}`, "Content-Length": "0" };
const upgrade = {
  Connection: "Upgrade",
  Upgrade: "websocket",
  "Sec-WebSocket-Version": "13",
  "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
};
const requests = [
  ["GET", paths.status, {}],
  ["GET", paths.queue, {}],
  ["GET", `${paths.run}?id=1`, {}],
  ["POST", paths.ticket, {}],
  ["POST", paths.stop, {}],
  ["GET", paths.runner, upgrade],
] as const;

async function statuses(change: Record<string, string>): Promise<number[]> {
  const all = { ...right, ...change };
  const headers = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== ""));
  return Promise.all(requests.map(([method, path, more]) => send(method, path, { ...headers, ...more })));
}

test("requests and WebSockets with the token, this host and no other origin are answered", async () => {
  expect(await statuses({})).toEqual([200, 200, 200, 200, 200, 101]);
  expect(await statuses({ Origin: `http://127.0.0.1:${port}` })).toEqual([200, 200, 200, 200, 200, 101]);
  expect(ends).toHaveLength(2);
});

test("requests and WebSockets without the token, or with a wrong one, are refused", async () => {
  for (const authorization of ["", "Bearer", `Bearer ${"b".repeat(64)}`, `Bearer ${token}a`, `Bearer ${token.slice(1)}`, token]) {
    expect(await statuses({ Authorization: authorization })).toEqual([401, 401, 401, 401, 401, 401]);
  }
  expect(await send("GET", `${paths.status}?token=${token}`, { Host: right.Host })).toBe(401);
});

test("what isn't the number of a run is a mistake, and not a run that doesn't exist", async () => {
  for (const id of ["", "?id=", "?id=0", "?id=-1", "?id=1.5", "?id=x"]) {
    expect(await send("GET", `${paths.run}${id}`, right)).toBe(400);
  }
});

test("requests and WebSockets for another host are refused, even with the token", async () => {
  for (const host of ["evil.example", `evil.example:${port}`, `localhost:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`]) {
    expect(await statuses({ Host: host })).toEqual([403, 403, 403, 403, 403, 403]);
  }
});

test("requests and WebSockets from another origin are refused, even with the token", async () => {
  for (const origin of ["http://evil.example", "null", `https://127.0.0.1:${port}`, `http://127.0.0.1:${port + 1}`]) {
    expect(await statuses({ Origin: origin })).toEqual([403, 403, 403, 403, 403, 403]);
  }
});

test("it can't be reached through another address of the computer", async () => {
  const others = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
  const other = others.find(({ family, internal }) => family === "IPv4" && !internal)?.address;
  if (!other) return;
  const reached = await new Promise((resolve) => {
    const socket = connect({ port, host: other, timeout: 2_000 }, () => resolve(true));
    socket.on("error", () => resolve(false)).on("timeout", () => resolve(false));
    socket.on("close", () => socket.destroy());
  });
  expect(reached).toBe(false);
});

test("a message that is too long or makes no sense closes that connection and harms nobody else", async () => {
  const ask = (name: string) => ({
    type: "ask",
    key: name,
    request: request({ name }),
    process: { pid: 1, started: "then" },
    askedAt: 1,
    id: null,
    grantedAt: null,
  });
  const open = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${paths.runner}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const seen = { closed: 0, messages: 0 };
    socket.onclose = ({ code }) => (seen.closed = code);
    socket.onmessage = () => seen.messages++;
    await until("the connection", () => socket.readyState === WebSocket.OPEN);
    return { socket, seen };
  };
  const good = await open();
  good.socket.send(JSON.stringify(ask("good")));
  const bad = [
    JSON.stringify(ask("x".repeat(maxMessageBytes))),
    "not json",
    "[]",
    JSON.stringify({ type: "end", result: "passed", exitCode: 0 }),
    JSON.stringify({ ...ask("bad"), process: { pid: "1; DROP TABLE runs", started: null } }),
  ];
  for (const text of bad) {
    const { socket, seen } = await open();
    socket.send(text);
    await until(`the end of the connection that sent ${text.slice(0, 50)}`, () => seen.closed);
  }
  // A type of a later version is no reason to close.
  good.socket.send(JSON.stringify({ type: "from the future" }));
  good.socket.send(JSON.stringify({ type: "use", processors: 1, memoryGiB: 1, processorSeconds: 1 }));
  await until("an answer", () => good.seen.messages > 0);
  expect({ closed: good.seen.closed, runs: store.current().map(({ name }) => name) }).toEqual({ closed: 0, runs: ["good"] });
  good.socket.close();
});

test("messages are checked in every part", () => {
  const end = { type: "end", result: "passed", exitCode: 0 };
  expect(readRunnerMessage(JSON.stringify(end))).toEqual(end as never);
  expect(readRunnerMessage(JSON.stringify({ ...end, result: "won" }))).toBeNull();
  expect(readRunnerMessage(JSON.stringify({ ...end, exitCode: 1.5 }))).toBeNull();
  expect(readRunnerMessage('{"type":"use","processors":-1,"memoryGiB":0,"processorSeconds":0}')).toBeNull();
  expect(readRunnerMessage('{"type":"toString"}')).toBe("unknown");
});

test("only the user can read the home folder and service.json, and the token is nowhere else", async () => {
  await using world = await World.open();
  const service = await world.service();
  const info = JSON.parse(await Bun.file(join(world.home, "service.json")).text());
  expect(info.token).toMatch(/^[0-9a-f]{64}$/);
  expect(await world.log()).not.toContain(info.token);
  if (process.platform === "win32") {
    // The folder of the user gives these rights to what is made in it. Nothing else may come with them.
    const { stdout } = Bun.spawnSync(["icacls", join(world.home, "service.json")]);
    const allowed = stdout.toString().match(/^.*:\([^\r\n]*/gm)!;
    expect(allowed.filter((line) => /Everyone|BUILTIN\\Users|Authenticated Users|S-1-1-0|S-1-5-11/.test(line))).toEqual([]);
  } else {
    expect(statSync(world.home).mode & 0o777).toBe(0o700);
    expect(statSync(join(world.home, "service.json")).mode & 0o777).toBe(0o600);
    const { stdout } = Bun.spawnSync(["ps", "-o", "args=", "-p", String(service.pid)]);
    expect(stdout.toString()).toContain("fast.ts");
    expect(stdout.toString()).not.toContain(info.token);
  }
});
