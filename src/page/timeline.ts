// Something over days, weeks or months: as columns that stand on each other, or as lines. What a pointer or the arrow
// keys find there is also in a table.

import type { Step } from "../service/page-protocol.ts";
import { make, makeDrawing } from "./element.ts";
import { current, periodInWords, scaleFor, shortPeriod, type Kind, type Scale } from "./figures.ts";

const height = 150;
const [widest, gap, corner] = [24, 2, 4];

export interface Series<Period> {
  /** Of the marks and their keys. */
  name: string;
  label: string;
  of(period: Period): number | null;
}

export interface About<Period> {
  title: string;
  note: string;
  marks: "columns" | "lines";
  kind: Kind;
  /** Columns from below. */
  series: Series<Period>[];
  write(value: number): string;
  /** Said of each period besides its series. */
  more?(period: Period): string;
}

export class Timeline<Period extends { at: number }> {
  readonly #root: HTMLElement;
  readonly #about: About<Period>;
  readonly #plot: HTMLElement;
  readonly #drawing = makeDrawing("svg", { "aria-hidden": "true" });
  readonly #cross: HTMLElement;
  readonly #tip = make("div", { class: "tip", attributes: { role: "status" } });
  readonly #scale = make("div", { class: "scale" });
  readonly #axis = make("p", { class: "axis" });
  readonly #table = make("tbody");
  readonly #details: HTMLDetailsElement;
  #periods: readonly Period[] = [];
  #step: Step = "day";
  #range: Scale = scaleFor("count", 0);
  #pointed: number | null = null;

  constructor(root: HTMLElement, about: About<Period>) {
    this.#root = root;
    this.#about = about;
    const { title, note, marks, series } = about;
    this.#cross = make("div", { class: marks === "columns" ? "band" : "cross" });
    this.#plot = make(
      "div",
      { class: "plot", attributes: { tabindex: "0", role: "group", "aria-label": `${title} over time. The arrow keys go through it.` } },
      this.#drawing,
      this.#cross,
      this.#tip,
    );
    const columns = ["When", ...series.map(({ label }) => label), ...(about.more ? ["Besides"] : [])];
    const head = make("tr", {}, ...columns.map((name) => make("th", { attributes: { scope: "col" } }, name)));
    this.#details = make("details", {}, make("summary", {}, "As a table"), make("div", { class: "table" }, make("table", {}, make("thead", {}, head), this.#table)));
    const isLine = marks === "lines";
    root.classList.add("timeline");
    root.replaceChildren(
      make("h2", {}, title),
      make("ul", { class: "legend" }, ...series.map(({ name, label }) => make("li", {}, make("i", { class: isLine ? `key ${name}` : name }), label))),
      this.#scale,
      this.#plot,
      this.#axis,
      make("div", { class: "foot" }, make("p", {}, note), this.#details),
    );
    new ResizeObserver(() => this.#draw()).observe(this.#plot);
    this.#details.addEventListener("toggle", () => this.#fillTable());
    this.#plot.addEventListener("pointermove", (event) => {
      const slot = Math.floor((event.clientX - this.#plot.getBoundingClientRect().left) / this.#slot);
      this.#point(Math.min(this.#periods.length - 1, Math.max(0, slot)));
    });
    for (const end of ["pointerleave", "blur"]) this.#plot.addEventListener(end, () => this.#point(null));
    this.#plot.addEventListener("keydown", (event) => this.#go(event));
  }

  show(step: Step, periods: readonly Period[]): void {
    this.#step = step;
    this.#periods = periods;
    this.#pointed = null;
    const { series, marks, kind } = this.#about;
    const heights = periods.map((period) => {
      const values = series.map(({ of }) => of(period) ?? 0);
      return marks === "columns" ? values.reduce((all, value) => all + value, 0) : Math.max(...values);
    });
    this.#range = scaleFor(kind, heights.reduce((most, value) => Math.max(most, value), 0));
    const { top, write } = this.#range;
    this.#scale.replaceChildren(...[top, top / 2, 0].map((value) => make("span", {}, write(value))));
    const middle = periods[(periods.length - 1) >> 1]!;
    this.#axis.replaceChildren(
      make("span", {}, shortPeriod(periods[0]!.at, step)),
      make("span", {}, shortPeriod(middle.at, step)),
      make("span", {}, current[step]),
    );
    this.#draw();
    this.#fillTable();
  }

  set isHidden(isHidden: boolean) {
    this.#root.hidden = isHidden;
  }

  get #slot(): number {
    return this.#plot.clientWidth / Math.max(1, this.#periods.length);
  }

  #x = (i: number) => (i + 0.5) * this.#slot;
  #y = (value: number) => (1 - value / this.#range.top) * height;

  #draw(): void {
    const width = this.#plot.clientWidth;
    if (width === 0) return;
    this.#drawing.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const grid = [0, 0.5].map((part) => lineAt(width, Math.max(0.5, part * height), "grid"));
    const marks = this.#about.marks === "columns" ? this.#columns() : this.#about.series.toReversed().flatMap((series) => this.#line(series));
    this.#drawing.replaceChildren(...grid, ...marks, lineAt(width, height - 0.5, "base"));
    this.#point(this.#pointed);
  }

  #columns(): SVGElement[] {
    const slot = this.#slot;
    const width = Math.max(1, Math.min(widest, slot - gap));
    return this.#periods.flatMap((period, i) => {
      const parts = this.#about.series.map(({ name, of }) => ({ name, value: of(period) ?? 0 })).filter(({ value }) => value > 0);
      const left = this.#x(i) - width / 2;
      let below = 0;
      return parts.map(({ name, value }, part) => {
        const bottom = this.#y(below) - (part > 0 ? gap : 0);
        below += value;
        // So that the smallest is still seen.
        const top = Math.min(this.#y(below), bottom - 1);
        const round = part === parts.length - 1 ? Math.min(corner, width / 2, bottom - top) : 0;
        const d = `M${left},${bottom}V${top + round}q0,${-round} ${round},${-round}h${width - 2 * round}q${round},0 ${round},${round}V${bottom}Z`;
        return makeDrawing("path", { class: `column ${name}`, d });
      });
    });
  }

  #line({ name, of }: Series<Period>): SVGElement[] {
    const points = this.#periods.flatMap((period, i) => {
      const value = of(period);
      return value === null ? [] : [{ x: this.#x(i).toFixed(1), y: this.#y(value).toFixed(1) }];
    });
    if (points.length === 0) return [];
    const line = makeDrawing("path", { class: `line ${name}`, d: `M${points.map(({ x, y }) => `${x},${y}`).join("L")}` });
    const hasDots = name !== "expected" && (this.#slot >= 14 || points.length === 1);
    return [line, ...(hasDots ? points.map(({ x, y }) => makeDrawing("circle", { class: name, cx: x, cy: y, r: "4" })) : [])];
  }

  #go(event: KeyboardEvent): void {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined || this.#periods.length === 0) return;
    event.preventDefault();
    const last = this.#periods.length - 1;
    this.#point(this.#pointed === null ? last : Math.min(last, Math.max(0, this.#pointed + step)));
  }

  #point(i: number | null): void {
    const period = i === null ? undefined : this.#periods[i];
    this.#pointed = period ? i : null;
    this.#cross.hidden = this.#tip.hidden = !period;
    if (!period) return;
    const [x, slot] = [this.#x(i!), this.#slot];
    const isBand = this.#about.marks === "columns";
    this.#cross.style.left = `${isBand ? x - slot / 2 : x}px`;
    if (isBand) this.#cross.style.width = `${slot}px`;
    const { series, more } = this.#about;
    // As they stand on each other.
    const lines = isBand ? series.toReversed() : series;
    this.#tip.replaceChildren(
      make("span", { class: "time" }, periodInWords(period.at, this.#step)),
      ...lines.map(({ name, label, of }) => make("span", {}, make("i", { class: `key ${name}` }), make("b", {}, this.#written(of(period))), ` ${label.toLowerCase()}`)),
      ...(more ? [make("span", {}, more(period))] : []),
    );
    const isRight = x > this.#plot.clientWidth / 2;
    this.#tip.style.left = isRight ? "auto" : `${x + slot / 2 + 6}px`;
    this.#tip.style.right = isRight ? `${this.#plot.clientWidth - x + slot / 2 + 6}px` : "auto";
  }

  #written(value: number | null): string {
    return value === null ? "–" : this.#about.write(value);
  }

  /** The last one first. */
  #fillTable(): void {
    if (!this.#details.open) return;
    const { series, more } = this.#about;
    this.#table.replaceChildren(
      ...this.#periods.toReversed().map((period) =>
        make(
          "tr",
          {},
          make("td", {}, periodInWords(period.at, this.#step)),
          ...series.map(({ of }) => make("td", {}, this.#written(of(period)))),
          more ? make("td", {}, more(period)) : null,
        ),
      ),
    );
  }
}

const lineAt = (width: number, y: number, name: string) =>
  makeDrawing("line", { class: name, x1: "0", x2: String(width), y1: String(y), y2: String(y) });
