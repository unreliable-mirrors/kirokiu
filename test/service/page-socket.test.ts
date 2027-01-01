// One page at a time, with a clock and a connection that the test moves: what must never slow down the service.

import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageCloseCodes, type ToPage } from "../../src/service/page-protocol.ts";
import { PageSocket, type Live } from "../../src/service/page-socket.ts";
import type { OneRun } from "../../src/service/protocol.ts";

const folder = mkdtempSync(join(tmpdir(), "kirokiu socket "));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const logOf = (id: number) => join(folder, `${id}.log`);
const KB = 1024;

function open(first: object = { type: "key", key: "right" }) {
  const page = {
    time: 1_000_000,
    heard: [] as ToPage[],
    buffered: 0,
    closed: 0,
    questions: [] as { days: number | null; isWanted(): boolean; answer(): void }[],
    socket: null as unknown as PageSocket,
    output: () => page.heard.flatMap((each) => (each.type === "output" ? [each] : [])),
  };
  const live: Live = {
    now: () => page.time,
    computer: { processors: 8, memoryGiB: 16, spareGiB: 2 },
    version: "1.0.0",
    past: () => [],
    moment: () => null,
    queue: () => ({ now: page.time, text: "{}" }),
    one: (id) => ({ id, state: "running", hold: false }) as OneRun,
    isCurrent: () => true,
    logOf,
    obey: () => null,
    history: ({ days }, isWanted) => new Promise((resolve) => page.questions.push({ days, isWanted, answer: () => resolve(null) })),
    guard: (act) => (act(), true),
  };
  page.socket = new PageSocket(live, (key) => key === "right");
  page.socket.opened({
    send: (text) => page.heard.push(JSON.parse(text) as ToPage),
    getBufferedAmount: () => page.buffered,
    close: (code) => (page.closed = code),
  });
  page.socket.hear(JSON.stringify(first));
  return page;
}

test("a page that takes nothing is sent nothing more, and is closed after a minute", () => {
  const page = open();
  writeFileSync(logOf(1), "some output\n");
  page.buffered = 2 * KB * KB;
  page.heard.length = 0;
  for (let second = 0; second < 60; second++) {
    page.socket.tellQueue(page.time, `{"second":${second}}`);
    page.socket.tellOutput();
    page.time += 1_000;
  }
  expect({ heard: page.heard, closed: page.closed }).toEqual({ heard: [], closed: 0 });
  page.time += 1_000;
  page.socket.tellQueue(page.time, "{}");
  expect(page.closed).toBe(pageCloseCodes.tooSlow);
  page.socket.closed();
});

test("one that catches up in time stays, and gets what is so by then", () => {
  const page = open();
  page.buffered = 2 * KB * KB;
  page.socket.tellQueue(page.time, '{"old":1}');
  page.time += 50_000;
  page.buffered = 0;
  page.socket.tellQueue(page.time, '{"new":1}');
  page.time += 50_000;
  page.socket.tellQueue(page.time, '{"new":1}');
  expect(page.closed).toBe(0);
  expect(page.heard.filter(({ type }) => type === "queue").slice(1)).toEqual([{ type: "queue", now: 1_050_000, queue: { new: 1 } }] as never);
  page.socket.closed();
});

test("of a log of many MB only the end is read, in small pieces, and the page is told that it isn't all", () => {
  const page = open();
  writeFileSync(logOf(2), `${"x".repeat(99)}\n`.repeat(100_000));
  const began = performance.now();
  page.socket.hear('{"type":"watch","run":2}');
  for (let i = 0; i < 5; i++) page.socket.tellOutput();
  expect(performance.now() - began).toBeLessThan(500);
  const output = page.output();
  expect(output.map(({ isCut }) => isCut)).toEqual([true, false]);
  expect(output[0]!.text).toStartWith(`${"x".repeat(99)}\n`);
  expect(Math.max(...output.map(({ text }) => text.length))).toBeLessThanOrEqual(64 * KB);
  page.socket.closed();
});

test("output that comes faster than a page can take is left out, and the page is never far behind", () => {
  const page = open();
  writeFileSync(logOf(3), "the beginning\n");
  page.socket.hear('{"type":"watch","run":3}');
  const lines = `${"y".repeat(99)}\n`.repeat(6_000);
  for (let i = 0; i < 20; i++) {
    appendFileSync(logOf(3), lines);
    page.socket.tellOutput();
  }
  appendFileSync(logOf(3), "the last line\n");
  for (let i = 0; i < 20; i++) page.socket.tellOutput();
  const output = page.output();
  expect(output[0]).toMatchObject({ text: "the beginning\n", isCut: false });
  expect(output.some(({ isCut }) => isCut)).toBe(true);
  expect(output.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThan(3 * KB * KB);
  expect(output.at(-1)!.text).toEndWith("the last line\n");
  page.socket.closed();
});

test("a question about the past before the key is not even looked at, and ends the connection", () => {
  const page = open({ type: "look", question: 1, at: { days: null, project: null, requester: null, sort: null } });
  expect({ closed: page.closed, heard: page.heard, questions: page.questions }).toEqual({ closed: pageCloseCodes.wrongKey, heard: [], questions: [] });
  page.socket.closed();
});

test("a new question about the past takes the place of the one before, and nobody works for a page that is gone", async () => {
  const page = open();
  const look = (days: number) => page.socket.hear(JSON.stringify({ type: "look", question: days, at: { days, project: null, requester: null, sort: null } }));
  look(7);
  look(30);
  const wanted = () => page.questions.map(({ isWanted }) => isWanted());
  expect(wanted()).toEqual([false, true]);
  for (const { answer } of page.questions) answer();
  await Bun.sleep(0);
  expect(page.heard.filter(({ type }) => type === "history")).toEqual([{ type: "history", question: 30, answer: null }]);
  page.socket.closed();
  expect(wanted()).toEqual([false, false]);
});

test("one very long line is shown from its end, and not read as a whole", () => {
  const page = open();
  writeFileSync(logOf(4), "z".repeat(5 * KB * KB));
  page.socket.hear('{"type":"watch","run":4}');
  for (let i = 0; i < 5; i++) page.socket.tellOutput();
  expect(page.output().reduce((sum, { text }) => sum + text.length, 0)).toBe(128 * KB);
  page.socket.closed();
});
