// The door of the dashboard, and what goes through it: a service without processes, over the real network.

import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { readPageFiles } from "../../src/service/page-files.ts";
import { pageCloseCodes } from "../../src/service/page-protocol.ts";
import { paths } from "../../src/service/protocol.ts";
import { openDesk, token } from "../page/desk.ts";
import { ask, enter, Visitor } from "../page/visitor.ts";
import { until } from "./world.ts";

const desk = await openDesk();
afterAll(() => desk[Symbol.asyncDispose]());
const { port, clock, turns, pages, logged, run } = desk;

const views = ["/", "/history", "/history?project=a+game"];
const files = [...readPageFiles().keys()];
const bearer = { authorization: `Bearer ${token}` };
const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };
const origin = `http://127.0.0.1:${port}`;
const pass = await enter(port, pages.makeTicket());
const visitors: Visitor[] = [];
async function visit(): Promise<Visitor> {
  const visitor = new Visitor(port, pass);
  visitors.push(visitor);
  await visitor.hears("queue");
  return visitor;
}
afterAll(() => visitors.forEach((visitor) => visitor.close()));

test("without the cookie a browser gets no page, no file and no connection, and is told how to come in", async () => {
  for (const cookie of ["", "kirokiu=x", `kirokiu-${port}=`, `kirokiu-${port}=${token}`, `${pass.cookie}0`, `kirokiu-1=${pass.cookie.split("=")[1]}`]) {
    const answers = await Promise.all([...views, ...files].map(async (path) => ({ path, ...(await ask(port, path, { cookie })) })));
    for (const { path, status, body } of answers) {
      expect({ path, status }).toEqual({ path, status: 401 });
      expect(body).toContain("kirokiu open");
    }
    expect((await ask(port, "/live", { ...upgrade, origin, cookie })).status).toBe(401);
  }
  expect((await ask(port, "/", { cookie: `other=1; ${pass.cookie}` })).status).toBe(200);
});

test("a ticket lets one browser in, once and for two minutes, and only who has the token gets one", async () => {
  expect((await ask(port, paths.ticket, {}, "POST")).status).toBe(401);
  expect((await ask(port, paths.ticket, { cookie: pass.cookie }, "POST")).status).toBe(401);
  const { ticket } = JSON.parse((await ask(port, paths.ticket, bearer, "POST")).body);
  const isUsed = async () => JSON.parse((await ask(port, `${paths.ticket}?ticket=${ticket}`, bearer)).body).isUsed;
  expect(await isUsed()).toBe(false);
  expect((await enter(port, ticket)).answer.status).toBe(200);
  expect(await isUsed()).toBe(true);
  expect((await enter(port, ticket)).answer).toMatchObject({ status: 401, headers: expect.not.objectContaining({ "set-cookie": expect.anything() }) });

  const late = pages.makeTicket();
  clock.ahead += 2 * 60 * 1000 + 1;
  expect((await enter(port, late)).answer.status).toBe(401);
  for (const wrong of ["", "x", token]) expect((await enter(port, wrong)).answer.status).toBe(401);
});

test("the browser never gets the token, and what it gets opens nothing that commands use", async () => {
  const { answer, cookie, key } = pass;
  expect(String(answer.headers["set-cookie"])).toMatch(/^kirokiu-\d+=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  const secret = cookie.split("=")[1]!;
  expect(secret).not.toBe(key);
  expect(JSON.stringify(answer)).not.toContain(token);
  for (const own of [secret, key]) {
    for (const [method, path] of [["GET", paths.status], ["GET", paths.queue], ["POST", paths.stop], ["POST", paths.ticket]] as const) {
      expect((await ask(port, path, { cookie, authorization: `Bearer ${own}` }, method)).status).toBe(401);
    }
  }
});

test("the cookie alone opens no connection, as every program on this address sees it: without the key nothing is said", async () => {
  for (const key of ["", token, pass.cookie.split("=")[1]!]) {
    const visitor = new Visitor(port, { ...pass, key });
    await until("the end of the connection", () => visitor.closed);
    expect({ closed: visitor.closed, heard: visitor.heard }).toEqual({ closed: pageCloseCodes.wrongKey, heard: [] });
  }
});

test("commands have no way to give a person's orders: the token opens no connection of a page", async () => {
  expect((await ask(port, "/live", { ...upgrade, ...bearer, origin })).status).toBe(401);
  for (const path of ["/live", "/", "/order", "/front", "/pause"]) {
    expect([401, 404, 405]).toContain((await ask(port, path, bearer, "POST")).status);
  }
  expect(Object.values(paths)).toEqual(["/status", "/hello", "/queue", "/run", "/ticket", "/stop", "/runner"]);
});

test("another website, and another port of this computer, can neither read nor connect, even with the cookie", async () => {
  const { cookie } = pass;
  for (const site of ["cross-site", "same-site"]) {
    const asScript = { cookie, "sec-fetch-site": site, "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" };
    for (const { status } of await Promise.all([...views, ...files].map((path) => ask(port, path, asScript)))) expect(status).toBe(403);
    for (const view of views) {
      // In a frame of its own page.
      expect((await ask(port, view, { cookie, "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" })).status).toBe(403);
      // A link that a person follows.
      expect((await ask(port, view, { cookie, "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).status).toBe(200);
    }
    expect((await ask(port, "/live", { ...upgrade, cookie, origin, "sec-fetch-site": site })).status).toBe(403);
  }
  for (const other of ["http://evil.example", "null", `http://127.0.0.1:${port + 1}`, `http://localhost:${port}`]) {
    expect((await ask(port, "/live", { ...upgrade, cookie, origin: other })).status).toBe(403);
    expect((await ask(port, "/", { cookie, origin: other })).status).toBe(403);
  }
  expect((await ask(port, "/live", { ...upgrade, cookie })).status).toBe(403);
  expect((await ask(port, "/", { cookie, host: `evil.example:${port}` })).status).toBe(403);
  expect((await ask(port, "/live", { ...upgrade, cookie, origin })).status).toBe(101);
});

test("every answer to a browser forbids scripts from elsewhere, frames, and telling others the address", async () => {
  const used = pages.makeTicket();
  await enter(port, used);
  const answers = [
    pass.answer,
    await ask(port, "/", {}),
    await ask(port, `/open?ticket=${used}`),
    ...(await Promise.all([...views, ...files].map((path) => ask(port, path, { cookie: pass.cookie })))),
  ];
  for (const { headers } of answers) {
    expect(headers).toMatchObject({
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "no-store",
    });
    expect(headers["access-control-allow-origin"]).toBeUndefined();
    const policy = String(headers["content-security-policy"]);
    expect(policy).toStartWith("default-src 'none'; ");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/unsafe|\*|https?:/);
    expect(policy.match(/font-src [^;]*/)?.[0] ?? "none").toBeOneOf(["font-src 'self'", "none"]);
  }
});

test("the page loads nothing from the internet, and has no way to read text as HTML", () => {
  const served = readPageFiles();
  for (const [path, { type, body: given }] of served) {
    if (type === "font/woff2") continue;
    const body = String(given);
    const elsewhere = [...body.matchAll(/(?:https?:)?\/\/[\w.-]+\.\w+[^\s"']*/g)].map(([link]) => link);
    expect({ path, elsewhere: elsewhere.filter((link) => !link.startsWith("http://www.w3.org/2000/svg")) }).toEqual({ path, elsewhere: [] });
    expect(body).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|setHTML|createContextualFragment|\beval\b|new Function|srcdoc/);
    for (const [, from] of body.matchAll(/(?:from|import)\s*"([^"]+)"/g)) expect([...served.keys()]).toContain(new URL(from!, `http://x${path}`).pathname);
    for (const [, from] of body.matchAll(/(?:src|href)="(\/[^"]+)"/g)) expect([...served.keys(), ...views]).toContain(from!);
  }
});

test("the typeface comes with the page, whole and only for a browser that was let in", async () => {
  const [path, font] = [...readPageFiles()].find(([, { type }]) => type === "font/woff2")!;
  const answer = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { cookie: pass.cookie } });
  expect(answer.headers.get("content-type")).toBe("font/woff2");
  expect(Buffer.from(await answer.arrayBuffer()).equals(Buffer.from(font.body as Uint8Array))).toBeTrue();
  expect((await ask(port, path)).status).toBe(401);
  // Each page asks for it before its stylesheet does, and the licence has to go along.
  for (const page of ["now", "history"]) expect(String(readPageFiles().get(`/page/${page}.html`)!.body)).toContain(`rel="preload" href="${path}"`);
  expect(await Bun.file(new URL(`../../src${path.replace(".woff2", "-license.txt")}`, import.meta.url)).text()).toContain("SIL OPEN FONT LICENSE");
});

test("a person can stop a run: its runner hears it, and the run counts as running until that has ended it", async () => {
  const visitor = await visit();
  const one = run("to stop");
  await visitor.hears("queue", ({ queue }) => queue.running.some(({ id, stoppingSince }) => id === one.id && stoppingSince === null));
  expect(await visitor.order({ do: "stop", run: one.id })).toBeNull();
  expect(one.heard.at(-1)).toEqual({ type: "stop", id: one.id });
  await visitor.hears("queue", ({ queue }) => queue.running.some(({ id, stoppingSince }) => id === one.id && stoppingSince !== null));
  one.end();
  await until("its end", () => !visitor.queue.running.some(({ id }) => id === one.id));
  expect(await visitor.order({ do: "stop", run: one.id })).toBe(`Run ${one.id} is over already.`);
});

test("a person can move a run to the front, and pause the queue and let it go on", async () => {
  const visitor = await visit();
  const alone = run("alone", { kind: "alone" });
  const [a, b] = [run("a"), run("b")] as const;
  expect(alone.heard[0]!.type).toBe("granted");

  expect(await visitor.order({ do: "front", run: b.id })).toBeNull();
  await until("the new order", () => visitor.queue.waiting[0]?.id === b.id);
  expect(await visitor.order({ do: "front", run: alone.id })).toBe(`Run ${alone.id} doesn't wait any more.`);

  expect(await visitor.order({ do: "pause" })).toBeNull();
  alone.end();
  expect([a, b].map(({ heard }) => heard.at(-1))).toMatchObject([{ reasons: [{ type: "paused" }] }, { reasons: [{ type: "paused" }] }]);
  await until("the pause", () => visitor.queue.pausedSince !== null);
  expect(await visitor.order({ do: "go-on" })).toBeNull();
  expect([a, b].map(({ heard }) => heard.at(-1)!.type)).toEqual(["granted", "granted"]);
  for (const each of [a, b]) each.end();
});

const everything = { days: null, project: null, requester: null, sort: null };

test("the history comes only over the connection of a page: commands have no way to it, and it is in no file", async () => {
  const one = run("private");
  clock.ahead += 1_000;
  one.end();
  const visitor = await visit();
  visitor.say({ type: "look", question: 1, at: everything });
  const { answer } = await visitor.hears("history");
  expect(answer).toMatchObject({ type: "all", sorts: expect.arrayContaining([expect.objectContaining({ name: "private", runs: 1 })]) });

  expect((await ask(port, "/history", bearer)).status).toBe(401);
  for (const view of views) expect((await ask(port, view, { cookie: pass.cookie })).body).not.toContain("private");
});

test("a history that can't be read is said to be so, and the page and the service go on", async () => {
  const visitor = await visit();
  const { past } = desk.store;
  desk.store.past = () => {
    throw new Error("the disk is gone");
  };
  visitor.say({ type: "look", question: 1, at: everything });
  expect((await visitor.hears("history")).answer).toBeNull();
  expect(logged.join("\n")).toContain("the disk is gone");
  desk.store.past = past;
  visitor.say({ type: "look", question: 2, at: everything });
  expect((await visitor.hears("history", ({ question }) => question === 2)).answer).not.toBeNull();
});

test("a question about the past that makes no sense is none, and closes that connection", async () => {
  const wrong = [null, {}, { ...everything, days: 0 }, { ...everything, days: 1e9 }, { ...everything, days: "7" }, { ...everything, project: 1 }, { ...everything, sort: { name: "x" } }];
  for (const at of wrong) {
    const visitor = await visit();
    visitor.say({ type: "look", question: 1, at });
    await until(`the end of the connection after ${JSON.stringify(at)}`, () => visitor.closed);
  }
});

test("an order that makes no sense is none, and closes that connection", async () => {
  const one = run("stays");
  for (const what of [{ do: "stop" }, { do: "stop", run: "1" }, { do: "stop", run: -1 }, { do: "stop", run: 1.5 }, { do: "end" }, null, "pause"]) {
    const visitor = await visit();
    visitor.say({ type: "order", order: 1, what });
    await until("the end of the connection", () => visitor.closed);
  }
  expect(one.heard.map(({ type }) => type)).toEqual(["granted"]);
  one.end();
});

test("a page follows the output of any run to its end, and learns how it ended", async () => {
  const visitor = await visit();
  const one = run("talks");
  visitor.say({ type: "watch", run: one.id });
  expect((await visitor.hears("run")).run).toMatchObject({ id: one.id, command: ["bun", "test"] });
  // Cut in the middle of a letter.
  const bytes = new TextEncoder().encode("a señal\n");
  const file = desk.logOf(one.id);
  writeFileSync(file, bytes.subarray(0, 5));
  await until("the first part", () => visitor.output === "a se");
  writeFileSync(file, bytes.subarray(5), { flag: "a" });
  await until("the rest", () => visitor.output === "a señal\n");
  clock.ahead += 2_001;
  one.end();
  expect(await visitor.hears("over")).toMatchObject({ hasOutput: true, run: { state: "passed", exitCode: 0 } });
  visitor.say({ type: "watch", run: 999_999 });
  expect(await visitor.hears("run", ({ run }) => run === null)).toMatchObject({ hasOutput: false });
});

test("names, folders and commands reach the page as they are, and cut where they are far too long", async () => {
  const visitor = await visit();
  const evil = "<script>alert(1)</script>";
  const one = run(evil, { folder: "x".repeat(4_000), command: Array.from({ length: 2_000 }, () => "word") });
  const { queue } = await visitor.hears("queue", ({ queue }) => queue.running.some(({ id }) => id === one.id));
  const shown = queue.running.find(({ id }) => id === one.id)!;
  expect(shown.name).toBe(evil);
  expect(JSON.stringify(shown).length).toBeLessThan(2_000);
  one.end();
});

test("neither the token nor anything that lets a browser in is ever logged", async () => {
  const ticket = pages.makeTicket();
  await ask(port, `/open?ticket=${ticket}`, { "sec-fetch-site": "cross-site" });
  await enter(port, ticket);
  turns.pause(false);
  const all = logged.join("\n");
  for (const secret of [token, ticket, pass.key, pass.cookie.split("=")[1]!]) expect(all).not.toContain(secret);
});
