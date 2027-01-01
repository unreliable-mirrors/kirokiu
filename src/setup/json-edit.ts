// Changes one thing in a JSON file and leaves every other character as it is: the order, the indentation, the kind of
// line ends, and how the numbers are written.

export type Json = null | boolean | number | string | Json[] | { [name: string]: Json };
export type Path = readonly (string | number)[];

interface Item {
  key?: string;
  /** With its name, if it has one. */
  start: number;
  value: Value;
}

interface Value {
  start: number;
  end: number;
  /** Null if it is no object or list. */
  items: Item[] | null;
}

/** Only for text that `JSON.parse` takes. */
function read(text: string): Value {
  let at = 0;
  const skip = (chars: RegExp) => {
    while (at < text.length && chars.test(text[at]!)) at++;
  };
  const word = () => {
    const start = at;
    if (text[at] === '"') {
      for (at++; text[at] !== '"'; at++) if (text[at] === "\\") at++;
      at++;
    } else skip(/[^\s,\]}]/);
    return text.slice(start, at);
  };
  const value = (): Value => {
    skip(/[\s\uFEFF]/);
    const start = at;
    const isObject = text[at] === "{";
    if (!isObject && text[at] !== "[") {
      word();
      return { start, end: at, items: null };
    }
    const items: Item[] = [];
    at++;
    for (skip(/[\s,]/); !/[\]}]/.test(text[at]!); skip(/[\s,]/)) {
      const start = at;
      const key = isObject ? (JSON.parse(word()) as string) : undefined;
      if (isObject) skip(/[\s:]/);
      items.push({ ...(key !== undefined && { key }), start, value: value() });
    }
    at++;
    return { start, end: at, items };
  };
  return value();
}

export const parseJson = (text: string) => JSON.parse(text.replace(/^\uFEFF/, "")) as Json;

/** Of two with the same name the last one counts, as for `JSON.parse`. */
const indexOf = (items: Item[], step: string | number) =>
  typeof step === "number" ? step : items.findLastIndex((item) => item.key === step);

/** The values along the path, as far as it exists. The first is the whole. */
function along(text: string, path: Path): Value[] {
  const values = [read(text)];
  for (const step of path) {
    const { items } = values.at(-1)!;
    const next = items?.[indexOf(items, step)];
    if (!next) break;
    values.push(next.value);
  }
  return values;
}

/** Sets the value there, with the objects on the way that are missing. */
export function set(text: string, path: Path, value: Json): string {
  const values = along(text, path);
  const last = values.at(-1)!;
  const result =
    values.length > path.length
      ? text.slice(0, last.start) + written(value, text, indentAt(text, last.start)) + text.slice(last.end)
      : insertMissing(text, values, path, value);
  return checked(result, text, (whole) => {
    holderOf(whole, path)[path.at(-1)!] = value;
  });
}

/** Adds the value at the end of the list there, and makes the list if it is missing. */
export function append(text: string, path: Path, value: Json): string {
  const values = along(text, path);
  const result =
    values.length > path.length ? insert(text, values.at(-1)!, value) : insertMissing(text, values, path, [value]);
  return checked(result, text, (whole) => {
    ((holderOf(whole, path)[path.at(-1)!] ??= []) as Json[]).push(value);
  });
}

function insertMissing(text: string, values: Value[], path: Path, value: Json): string {
  const [name, ...rest] = path.slice(values.length - 1);
  const whole = rest.reduceRight<Json>((inner, step) => ({ [step]: inner }), value);
  return insert(text, values.at(-1)!, whole, String(name));
}

/** The object or list that holds the end of the path. Made if it is missing. */
function holderOf(whole: Json, path: Path): Record<string, Json> {
  let at = whole as Record<string, Json>;
  for (const step of path.slice(0, -1)) at = (at[step] ??= {}) as Record<string, Json>;
  return at;
}

/** Takes it away, and then what holds nothing any more because of that. */
export function take(text: string, path: Path): string {
  const values = along(text, path);
  let depth = path.length - 1;
  while (depth > 0 && values[depth]!.items!.length === 1) depth--;
  const holder = values[depth]!;
  const items = holder.items!;
  const index = indexOf(items, path[depth]!);
  const [before, after] = [items[index - 1], items[index + 1]];
  let [from, to] = [holder.start + 1, holder.end - 1];
  if (before) [from, to] = [before.value.end, items[index]!.value.end];
  else if (after) [from, to] = [items[index]!.start, after.start];
  return checked(text.slice(0, from) + text.slice(to), text, (whole) => {
    const at = holderOf(whole, path.slice(0, depth + 1));
    if (Array.isArray(at)) at.splice(path[depth] as number, 1);
    else delete at[path[depth]!];
  });
}

function insert(text: string, holder: Value, value: Json, name?: string): string {
  const { items } = holder;
  if (!items) throw new Error("There is no room for it");
  const last = items.at(-1);
  const outer = indentAt(text, holder.start);
  // As its neighbours, if they have lines of their own.
  const beside = last && /^\s*$/.test(lineBefore(text, last.start)) ? lineBefore(text, last.start) : outer + unitOf(text);
  const own = (name === undefined ? "" : `${JSON.stringify(name)}: `) + written(value, text, beside);
  const eol = isOneLine(text) ? "" : eolOf(text);
  if (last) return `${text.slice(0, last.value.end)},${eol ? eol + beside : " "}${own}${text.slice(last.value.end)}`;
  return text.slice(0, holder.start + 1) + (eol ? eol + beside + own + eol + outer : own) + text.slice(holder.end - 1);
}

function written(value: Json, text: string, indent: string): string {
  if (isOneLine(text)) return JSON.stringify(value);
  return JSON.stringify(value, null, unitOf(text)).replaceAll("\n", eolOf(text) + indent);
}

/** Somebody wants it short. An empty object doesn't say so. */
const isOneLine = (text: string) => !/\n/.test(text.trim()) && !/^\uFEFF?\{\s*\}\s*$/.test(text);
export const eolOf = (text: string) => (/\r\n/.test(text) ? "\r\n" : "\n");
/** What the first line that is indented has in front. */
const unitOf = (text: string) => /\n([ \t]+)\S/.exec(text)?.[1] ?? "  ";
const lineBefore = (text: string, at: number) => text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
const indentAt = (text: string, at: number) => /^[ \t]*/.exec(lineBefore(text, at))![0];

/** Nothing is written that means anything else than it should. */
function checked(result: string, text: string, change: (value: Json) => void): string {
  const expected = parseJson(text);
  change(expected);
  if (!Bun.deepEquals(parseJson(result), expected, true)) throw new Error("The change would have damaged the file");
  return result;
}
