import { expect, test } from "bun:test";
import { OutputText } from "../../src/page/text.ts";

const all = (...pieces: string[]) => {
  const text = new OutputText();
  return pieces.map((piece) => text.add(piece)).join("");
};

test("colours, titles and links for a terminal are left out, wherever the pieces are cut", () => {
  const output = "\x1b[1;32mgreen\x1b[0m \x1b]0;a title\x07and \x1b]8;;http://x\x1b\\a link\x1b]8;;\x1b\\ \x1b(Bend\n";
  expect(all(output)).toBe("green and a link end\n");
  for (let i = 1; i < output.length; i++) expect(all(output.slice(0, i), output.slice(i))).toBe("green and a link end\n");
});

test("a line that is written over again and again becomes one line each time", () => {
  expect(all("10%\r20%\r", "100%\r", "\ndone\r\n")).toBe("10%\n20%\n100%\ndone\n");
});

test("what can't be seen or turns letters around is left out, and HTML stays as it is", () => {
  expect(all("a\x00b\x08c\u202egnp.exe\u2066\ttab")).toBe("abcgnp.exe\ttab");
  expect(all("<script>alert(1)</script>&amp;")).toBe("<script>alert(1)</script>&amp;");
});

test("an order to a terminal that never ends holds nothing back for ever", () => {
  expect(all("\x1b]", "x".repeat(10_000), "more").length).toBeGreaterThan(10_000);
});
