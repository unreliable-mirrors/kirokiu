// The tables of the history: all sorts of runs, the last runs of one, and how good the expectations were.

import type { Expectation, PastOne, SortRow } from "../service/page-protocol.ts";
import { amount, exactTime, oneLine } from "../words.ts";
import { make } from "./element.ts";
import { count, gib, inAll, moment, off, percent } from "./figures.ts";
import type { Order } from "./place.ts";

const head = (name: string, title = "") => make("th", { title, attributes: { scope: "col" } }, name);
const cell = (...children: (Node | string | null)[]) => make("td", {}, ...children);
const known = <Value>(value: Value | null, write: (value: Value) => string) => cell(value === null ? make("span", { class: "unknown", title: "Not known" }, "–") : write(value));

interface Column {
  order: Order;
  name: string;
  title: string;
  of(sort: SortRow): number | string | null;
}

const columns: Column[] = [
  { order: "name", name: "Runs of", title: "Their name and project", of: ({ project, name }) => `${project} ${name}` },
  { order: "ran", name: "Ran in all", title: "All of them together", of: ({ ranMs }) => ranMs },
  { order: "waited", name: "Waited in all", title: "From when they were asked for until they started", of: ({ waitedInAllMs }) => waitedInAllMs },
  { order: "time", name: "Time", title: "How long one takes: the median of the last ones", of: ({ ms }) => ms.usual?.value ?? null },
  { order: "processors", name: "Processors", title: "Logical processors in use by one: the median of the last ones", of: ({ processors }) => processors.usual?.value ?? null },
  { order: "memory", name: "Peak memory", title: "The highest of the last ones", of: ({ memoryGiB }) => memoryGiB.usual?.value ?? null },
  { order: "runs", name: "Runs", title: "How many started and ended", of: ({ runs }) => runs },
  { order: "failed", name: "Failed", title: "How many of them failed", of: ({ failed }) => failed },
  { order: "off", name: "Off", title: "How far the expected time was from the real one: the median of the last ones", of: ({ ms }) => ms.off?.value ?? null },
];

/** What isn't known is always at the end. */
export function inOrder(sorts: readonly SortRow[], order: Order, isUp: boolean): SortRow[] {
  const { of } = columns.find((column) => column.order === order)!;
  return [...sorts].sort((a, b) => {
    const [one, other] = [of(a), of(b)];
    if (one === null || other === null) return Number(one === null) - Number(other === null);
    const least = typeof one === "string" ? one.localeCompare(other as string) : one - (other as number);
    return isUp ? least : -least;
  });
}

export interface SortsActs {
  /** For a link that leads to it. */
  addressOf(sort: SortRow): string;
  open(sort: SortRow, event: MouseEvent): void;
  orderBy(order: Order): void;
}

export function makeSorts(sorts: readonly SortRow[], most: number, order: Order, isUp: boolean, acts: SortsActs): HTMLTableElement {
  const longest = sorts.reduce((all, { ranMs }) => Math.max(all, ranMs), 1);
  const heads = columns.map((column) => {
    const isOrder = column.order === order;
    const button = make("button", { onClick: () => acts.orderBy(column.order), attributes: { "data-order": column.order } }, column.name);
    const attributes: Record<string, string> = { scope: "col" };
    if (isOrder) attributes["aria-sort"] = isUp ? "ascending" : "descending";
    return make("th", { title: column.title, attributes }, button);
  });
  const rows = inOrder(sorts, order, isUp).slice(0, most).map((sort) => {
    const { project, name, runs, failed, ms, processors, memoryGiB, ranMs, waitedInAllMs } = sort;
    const link = make("a", { attributes: { href: acts.addressOf(sort) }, onClick: (event) => acts.open(sort, event) }, oneLine(name));
    const bar = make("i");
    bar.style.width = `${(100 * ranMs) / longest}%`;
    return make(
      "tr",
      {},
      make("th", { attributes: { scope: "row" } }, link, make("span", { class: "project" }, oneLine(project))),
      cell(inAll(ranMs), make("span", { class: "bar" }, bar)),
      cell(inAll(waitedInAllMs)),
      known(ms.usual, ({ value }) => exactTime(value)),
      known(processors.usual, ({ value }) => amount(value)),
      known(memoryGiB.usual, ({ value }) => gib(value)),
      cell(count(runs)),
      cell(count(failed), failed > 0 ? make("span", { class: "share" }, ` ${percent(failed, runs)}`) : null),
      known(ms.off, ({ value }) => off(value)),
    );
  });
  return make("table", { class: "sorts" }, make("thead", {}, make("tr", {}, ...heads)), make("tbody", {}, ...rows));
}

/** How it ended. */
export function resultOf({ state, ms, exitCode }: Pick<PastOne, "state" | "ms" | "exitCode">): string {
  if (ms === null) return state === "lost" ? "ended by force while it waited" : "gave up waiting";
  if (state === "lost") return "ended by force";
  return state === "passed" || exitCode === null ? state : `${state}, exit code ${exitCode}`;
}

/** What is there to read of it. */
export function outputOf({ hold, ms, hasLog }: Pick<PastOne, "hold" | "ms" | "hasLog">): string {
  if (hold) return "a hold has none";
  if (ms === null) return "never started";
  return hasLog ? "there" : "gone by now";
}

export function makeLast(runs: readonly PastOne[], open: (run: PastOne) => void): HTMLTableElement {
  const names = ["Run", "Ended", "Result", "Took", "Waited", "Processors", "Peak memory", "Asked by", "Branch", "Commit", "Output"];
  const rows = runs.map((run) => {
    const { id, state, endedAt, ms, slept, waitedMs, processors, memoryGiB, requester, branch, commit, work } = run;
    const button = make("button", { class: "name", onClick: () => open(run), attributes: { "aria-label": `Run ${id}: show its output and command` } }, String(id));
    return make(
      "tr",
      {},
      make("th", { attributes: { scope: "row" } }, button),
      cell(moment(endedAt)),
      make("td", { class: "state", attributes: { "data-state": state } }, resultOf(run)),
      known(ms, (value) => (slept ? `${exactTime(value)}, with sleep` : work === null ? exactTime(value) : `${exactTime(value)} for ${count(work)}`)),
      cell(exactTime(waitedMs)),
      known(processors, amount),
      known(memoryGiB, gib),
      known(requester, (text) => oneLine(text)),
      known(branch, (text) => oneLine(text)),
      commit === null ? known(null, String) : make("td", { title: oneLine(commit) }, make("code", {}, oneLine(commit).slice(0, 8))),
      make("td", { class: run.hasLog ? "" : "unknown" }, outputOf(run)),
    );
  });
  return make("table", { class: "last" }, make("thead", {}, make("tr", {}, ...names.map((name) => head(name)))), make("tbody", {}, ...rows));
}

const shares: { name: keyof Expectation; label: string }[] = [
  { name: "farLess", label: "Less than half" },
  { name: "less", label: "Less" },
  { name: "right", label: "About as expected" },
  { name: "more", label: "More" },
  { name: "farMore", label: "More than double" },
];
const measured = { ms: "Time", processors: "Processors", memoryGiB: "Memory" } as const;

export function makeExpected(expectations: Record<keyof typeof measured, Expectation>): HTMLElement[] {
  const all = (of: Expectation) => shares.reduce((sum, { name }) => sum + of[name], 0);
  const rows = (Object.keys(measured) as (keyof typeof measured)[]).map((what) => {
    const of = expectations[what];
    const sum = all(of);
    const parts = shares.filter(({ name }) => of[name] > 0).map(({ name, label }) => {
      const part = make("i", { class: name, title: `${label}: ${count(of[name])} of ${count(sum)}` });
      part.style.flexGrow = String(of[name]);
      return part;
    });
    const words = sum === 0 ? "Nothing is known yet" : `${percent(of.right, sum)} about as expected, ${percent(of.more + of.farMore, sum)} more, ${percent(of.less + of.farLess, sum)} less`;
    return make("li", {}, make("b", {}, measured[what]), make("span", {}, words), make("div", { class: "parts", attributes: { "aria-hidden": "true" } }, ...parts));
  });
  const table = make(
    "table",
    {},
    make("thead", {}, make("tr", {}, head("Runs that needed"), ...shares.map(({ label }) => head(label)))),
    make("tbody", {}, ...(Object.keys(measured) as (keyof typeof measured)[]).map((what) => make("tr", {}, make("td", {}, measured[what]), ...shares.map(({ name }) => cell(count(expectations[what][name])))))),
  );
  return [
    make("ul", { class: "legend" }, ...shares.map(({ name, label }) => make("li", {}, make("i", { class: name }), label))),
    make("ul", { class: "measured" }, ...rows),
    make(
      "div",
      { class: "foot" },
      make("p", {}, "With more than expected too much may run at once. With less, room stood empty while others waited. “About” is from 20% less to 25% more."),
      make("details", {}, make("summary", {}, "As a table"), make("div", { class: "table" }, table)),
    ),
  ];
}
