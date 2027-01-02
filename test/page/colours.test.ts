// Whether the page can be read and its charts can be told apart, worked out from the stylesheet: in light and dark, and
// both on screens that show sRGB and on those that show Display P3.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const sheet = readFileSync(join(import.meta.dir, "../../src/page/page.css"), "utf8").replaceAll("\r\n", "\n");
const [, forAll = "", forP3 = "", rules = ""] = /^(.*?)@media \(color-gamut: p3\)(.*?)\n\}\n(.*)$/s.exec(sheet) ?? [];

type Three = [number, number, number];
type Matrix = [Three, Three, Three];
const times = (matrix: Matrix, [a, b, c]: Three) => matrix.map((row) => row[0] * a + row[1] * b + row[2] * c) as Three;
const each = (three: Three, change: (value: number) => number) => three.map(change) as Three;
const within = (value: number) => Math.min(1, Math.max(0, value));

// Both spaces have the same curve. The matrices are those of CSS Color 4, and OKLab is Björn Ottosson's.
const toLight = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const fromLight = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const srgbOfP3: Matrix = [
  [1.2249401762805598, -0.22494017628055996, 0],
  [-0.042056954709688163, 1.0420569547096881, 0],
  [-0.019637554590334432, -0.078636045550631889, 1.0982736001409663],
];
const p3OfSrgb: Matrix = [
  [0.82246196871436230, 0.17753803128563775, 0],
  [0.033194199423580345, 0.96680580057641966, 0],
  [0.017082630721120033, 0.072397439663960485, 0.91051992961491954],
];
const conesOfSrgb: Matrix = [
  [0.4122214708, 0.5363325363, 0.0514459929],
  [0.2119034982, 0.6806995451, 0.1073969566],
  [0.0883024619, 0.2817188376, 0.6299787005],
];
const labOfCones: Matrix = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
];
const conesOfLab: Matrix = [
  [1, 0.3963377774, 0.2158037573],
  [1, -0.1055613458, -0.0638541728],
  [1, -0.0894841775, -1.291485548],
];
const srgbOfCones: Matrix = [
  [4.0767416621, -3.3077115913, 0.2309699292],
  [-1.2684380046, 2.6097574011, -0.3413193965],
  [-0.0041960863, -0.7034186147, 1.707614701],
];
/** Every colour here is the light of sRGB, which goes below 0 and above 1 for what sRGB can't show. */
const labOf = (colour: Three) => times(labOfCones, each(times(conesOfSrgb, colour), Math.cbrt));
const ofLab = (lab: Three) => times(srgbOfCones, each(times(conesOfLab, lab), (value) => value ** 3));

interface Screen {
  isDark: boolean;
  isP3: boolean;
}
const screens: Screen[] = [false, true].flatMap((isDark) => [false, true].map((isP3) => ({ isDark, isP3 })));

const valuesIn = (text: string) => Object.fromEntries([...text.matchAll(/^\s*(--[\w-]+): (.+);$/gm)].map(([, name, value]) => [name!, value!]));

/** What the commas divide, but not those in brackets within. */
function partsOf(inside: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const letter of inside) {
    if (letter === "(") depth++;
    if (letter === ")") depth--;
    if (letter === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += letter;
  }
  return parts.map((part) => part.trim());
}

function colourOf(name: string, { isDark, isP3 }: Screen): Three {
  const values = { ...valuesIn(forAll), ...(isP3 ? valuesIn(forP3) : {}) };
  const read = (text: string): Three => {
    const [, what, inside = ""] = /^([\w-]+)\((.*)\)$/.exec(text) ?? [];
    if (text === "white") return [1, 1, 1];
    if (/^#[\da-f]{6}$/.test(text)) return [1, 3, 5].map((at) => toLight(parseInt(text.slice(at, at + 2), 16) / 255)) as Three;
    if (what === "var" && values[inside]) return read(values[inside]);
    if (what === "color" && inside.startsWith("display-p3 ")) return times(srgbOfP3, each(inside.split(" ").slice(1).map(Number) as Three, toLight));
    const parts = partsOf(inside);
    if (what === "light-dark" && parts.length === 2) return read(parts[isDark ? 1 : 0]!);
    const [, first, percent] = /^(.+) (\d+)%$/.exec(parts[1] ?? "") ?? [];
    if (what === "color-mix" && parts[0] === "in oklab" && first && parts.length === 3) {
      const [one, other] = [labOf(read(first)), labOf(read(parts[2]!))];
      return ofLab(one.map((value, at) => other[at]! + (value - other[at]!) * (Number(percent) / 100)) as Three);
    }
    throw new Error(`What colour is ${text}?`);
  };
  return read(`var(--${name})`);
}

/**
 * APCA, the contrast of a text on what is behind it: from 0 to about 106. The constants are those of apca-w3 0.1.9
 * (0.0.98G-4g) by Andrew Somers, https://github.com/Myndex/apca-w3: each space has its own weights.
 */
function contrast(text: Three, behind: Three, { isP3 }: Screen): number {
  const weights: Three = isP3 ? [0.228982959480578, 0.691749262585238, 0.0792677779341829] : [0.2126729, 0.7151522, 0.072175];
  const [ofText, ofBehind] = [text, behind].map((colour) => {
    const shown = each(isP3 ? times(p3OfSrgb, colour) : colour, (value) => fromLight(within(value)) ** 2.4);
    const light = shown.reduce((sum, value, at) => sum + value * weights[at]!, 0);
    return light > 0.022 ? light : light + (0.022 - light) ** 1.414;
  }) as [number, number];
  const by = 1.14 * (ofBehind > ofText ? ofBehind ** 0.56 - ofText ** 0.57 : ofText ** 0.62 - ofBehind ** 0.65);
  return by < 0.1 ? 0 : (by - 0.027) * 100;
}

/** What people see who lack a kind of cone, by Machado, Oliveira and Fernandes, 2009, at its full strength. */
const eyes: Record<string, Matrix> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};
/** A hundredth of OKLab is about the least that can be seen. */
const apart = (one: Three, other: Three) => 100 * Math.hypot(...labOf(one).map((value, at) => value - labOf(other)[at]!));
const seenBy = (eye: Matrix, colour: Three) => each(times(eye, each(colour, within)), within);

const nameOf = ({ isDark, isP3 }: Screen) => `${isDark ? "dark" : "light"}, ${isP3 ? "P3" : "sRGB"}`;
/** Says all that misses the mark at once, each with its value. */
const missing = (pairs: string[], mark: number, measure: (one: Three, other: Three, screen: Screen) => number) =>
  screens.flatMap((screen) =>
    pairs.flatMap((pair) => {
      const [one, other] = pair.split(" on ").map((name) => colourOf(name, screen)) as [Three, Three];
      const value = measure(one, other, screen);
      return value >= mark ? [] : [`${pair}, ${nameOf(screen)}: ${value.toFixed(1)}`];
    }),
  );

test("the contrast is worked out as APCA says", () => {
  const [srgb] = screens as [Screen];
  const grey = (value: number): Three => each([value, value, value], (part) => toLight(part / 255));
  // From the page of apca-w3: #888 and #fff, and the other way round.
  expect(contrast(grey(0x88), grey(0xff), srgb)).toBeCloseTo(63.056, 2);
  expect(contrast(grey(0xff), grey(0x88), srgb)).toBeCloseTo(68.541, 2);
  expect(contrast(grey(0), grey(0xaa), srgb)).toBeCloseTo(58.146, 2);
});

test("text that is read has a contrast of Lc 75 or more", () => {
  const pairs = [
    "ink on plane",
    "ink on card",
    "ink on well",
    "ink on wash",
    "ink on track",
    "ink on amber-wash",
    "ink on red-wash",
    "plane on ink",
    "plane on statement",
    "soft on card",
    "soft on well",
    "soft on hover",
    "red-text on hover",
    "soft-on-plane on plane",
    "red-text on card",
    "on-strong on red-text",
    "on-strong on work",
  ];
  expect(missing(pairs, 75, contrast)).toEqual([]);
});

test("large text has Lc 60, and what carries a meaning in charts and signs Lc 45", () => {
  expect(missing(["statement on plane", "red-text on plane"], 60, contrast)).toEqual([]);
  const marks = ["work", "kept", "amber", "red", "lost", "lost-pale", "even"].map((mark) => `${mark} on card`);
  expect(missing([...marks, "work on plane", "work on track", "work on well", "on-amber on amber"], 45, contrast)).toEqual([]);
});

test("colours that touch in a chart can be told apart, also with each kind of colour blindness", () => {
  const touching = [
    "work on kept",
    "work on amber",
    "work on lost",
    "work on even",
    "even on red",
    "work on red",
    "kept on even",
    "even on lost-pale",
    "lost-pale on lost",
  ];
  expect(missing(touching, 12, apart)).toEqual([]);
  for (const [kind, eye] of Object.entries(eyes)) {
    expect({ kind, missing: missing(touching, 8, (one, other) => apart(seenBy(eye, one), seenBy(eye, other))) }).toEqual({ kind, missing: [] });
  }
});

test("the statement is in the two colours as they were chosen, and sRGB gets a colour that it can show", () => {
  const [inLight, inLightP3, inDark, inDarkP3] = screens.map((screen) => [colourOf("statement", screen), colourOf("plane", screen)]);
  const [purple, mint] = [valuesIn(forP3)["--purple"], valuesIn(forP3)["--mint"]];
  expect([purple, mint]).toEqual(["color(display-p3 0.165740309 0.0029354842 0.1630338669)", "color(display-p3 0.2777829368 0.9532252399 0.665967883)"]);
  expect([inDark, inDarkP3]).toEqual([inLight!.toReversed(), inLightP3!.toReversed()]);
  // Of the same lightness, and not what is left of it after clipping.
  for (const at of [0, 1]) expect(labOf(inLight![at]!)[0]).toBeCloseTo(labOf(inLightP3![at]!)[0], 2);
  // The page for somebody who isn't let in has no stylesheet, and says the same again.
  const note = readFileSync(join(import.meta.dir, "../../src/service/pages.ts"), "utf8");
  for (const values of [valuesIn(forAll), valuesIn(forP3)]) expect(note).toContain(`--purple:${values["--purple"]};--mint:${values["--mint"]}`);
});

test("colours are only in the list at the top, and each that is used is there", () => {
  expect(rules).toContain("body {");
  expect(rules.match(/#[\da-f]{3,8}\b(?=[^{]*;)|\b(?:rgb|hsl|oklch|oklab|color|light-dark)\(/g)).toBeNull();
  const known = Object.keys(valuesIn(forAll));
  expect([...new Set([...sheet.matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name!))].filter((name) => !known.includes(name))).toEqual([]);
  expect(known.filter((name) => !sheet.includes(`var(${name})`))).toEqual([]);
});
