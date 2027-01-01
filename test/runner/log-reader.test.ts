import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LogReader } from "../../src/runner/log-reader.ts";

const folder = mkdtempSync(join(tmpdir(), "kirokiu-log-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
let count = 0;

/** The last lines of a log with this content, and whether they were cut. */
function last(content: string | Uint8Array, lines: number, most = 1_000) {
  const path = join(folder, `${++count}.log`);
  writeFileSync(path, content);
  const log = new LogReader(path);
  expect(log.open()).toBe(true);
  const isCut = log.skipToLast(lines, most);
  const rest = Buffer.from(log.read() ?? []);
  log.close();
  return { isCut, rest, text: rest.toString() };
}

test("the last lines are the last ones, also without an end, and empty ones count", () => {
  expect(last("a\nb\nc\n", 2).text).toBe("b\nc\n");
  expect(last("a\nb\nc", 2).text).toBe("b\nc");
  expect(last("a\n\n\n", 2).text).toBe("\n\n");
  expect(last("\na\n", 2).text).toBe("\na\n");
  expect(last("\na\n", 1).text).toBe("a\n");
  expect(last("a\nb\n", 2)).toMatchObject({ text: "a\nb\n", isCut: false });
  expect(last("a\nb\n", 9).text).toBe("a\nb\n");
  expect(last("", 9)).toMatchObject({ text: "", isCut: false });
  expect(last("\n", 1).text).toBe("\n");
});

test("lines that are too long are cut at their beginning, and not within a letter", () => {
  expect(last("x".repeat(50), 2, 10)).toMatchObject({ text: "x".repeat(10), isCut: true });
  expect(last(`${"é".repeat(20)}\n`, 1, 10)).toMatchObject({ text: "éééé\n", isCut: true });
  expect(last(`${"x".repeat(50)}\nabc\n`, 1, 10)).toMatchObject({ text: "abc\n", isCut: false });
  // Exactly as much as is looked at.
  expect(last(`${"x".repeat(50)}\nabcdefghi\n`, 1, 11)).toMatchObject({ text: "abcdefghi\n", isCut: false });
});

test("bytes that are no text stay as they are", () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  // The only line end is byte 10.
  expect(last(bytes, 1).rest.equals(bytes.subarray(11))).toBe(true);
  expect(last(bytes, 2).rest.equals(bytes)).toBe(true);
});

test("the end of a log of 50 MB is there at once, and what is added comes after it", () => {
  const path = join(folder, "much.log");
  writeFileSync(path, "");
  truncateSync(path, 50 * 1024 * 1024);
  appendFileSync(path, "\none\ntwo\n");
  const log = new LogReader(path);
  log.open();
  const before = performance.now();
  expect(log.skipToLast(2, 256 * 1024)).toBe(false);
  expect(performance.now() - before).toBeLessThan(500);
  expect(Buffer.from(log.read()!).toString()).toBe("one\ntwo\n");
  expect(log.read()).toBeNull();
  appendFileSync(path, "three");
  expect(Buffer.from(log.read()!).toString()).toBe("three");
  log.close();
});

test("a log that isn't there can be opened later", () => {
  const path = join(folder, "later.log");
  const log = new LogReader(path);
  expect(log.open()).toBe(false);
  writeFileSync(path, "now");
  expect(log.open()).toBe(true);
  log.close();
});
