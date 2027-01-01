// One half of the computer, its processors or its memory: how much is in use now, how much of the rest is kept for what
// runs, and how that was over the last 30 minutes.

import type { Moment } from "../service/page-protocol.ts";
import { amount, clock } from "../words.ts";
import { make, makeDrawing, setText } from "./element.ts";

const spanMs = 30 * 60 * 1000;
/** They come every 10 s. Where more is missing no service was there, and nobody knows how it was. */
const gapMs = 25_000;
const height = 104;

export interface Half {
  title: string;
  /** Goes on after "5.2 of 16". */
  unit: string;
  all: number;
  note: string;
  inUse(moment: Moment): number;
  kept(moment: Moment): number | null;
}

interface Point {
  at: number;
  inUse: number;
  /** In use and kept together, never more than there is. Null if nobody knows. */
  top: number | null;
}

export class Chart {
  readonly #half: Half;
  readonly #figure = make("strong");
  readonly #parts = { inUse: make("i", { class: "in-use" }), kept: make("i", { class: "kept" }) };
  readonly #legend = { inUse: make("b"), kept: make("b"), free: make("b") };
  readonly #plot: HTMLElement;
  readonly #drawing = makeDrawing("svg", { "aria-hidden": "true" });
  readonly #cross = make("div", { class: "cross" });
  readonly #tip = make("div", { class: "tip", attributes: { role: "status" } });
  readonly #table = make("tbody");
  readonly #details: HTMLDetailsElement;
  #points: Point[] = [];
  #now = 0;
  #pointed: number | null = null;

  constructor(root: HTMLElement, half: Half) {
    this.#half = half;
    const { title, unit, all, note } = half;
    const entry = (name: string, label: string, value: HTMLElement) =>
      make("li", {}, make("i", { class: name }), `${label} `, value);
    this.#plot = make(
      "div",
      { class: "plot", attributes: { tabindex: "0", role: "group", "aria-label": `${title} over the last 30 minutes. The arrow keys go through it.` } },
      this.#drawing,
      this.#cross,
      this.#tip,
    );
    const head = make("tr", {}, ...["Time", "In use", "Kept", "Free"].map((name) => make("th", { attributes: { scope: "col" } }, name)));
    this.#details = make("details", {}, make("summary", {}, "As a table"), make("div", { class: "table" }, make("table", {}, make("thead", {}, head), this.#table)));
    root.replaceChildren(
      make("h2", {}, title),
      make("p", { class: "figure" }, this.#figure, ` of ${amount(all)} ${unit} in use`),
      make("div", { class: "meter" }, this.#parts.inUse, this.#parts.kept),
      make(
        "ul",
        { class: "legend" },
        entry("in-use", "In use", this.#legend.inUse),
        entry("kept", "Kept for what runs", this.#legend.kept),
        entry("free", "Free", this.#legend.free),
      ),
      make("div", { class: "scale" }, make("span", {}, amount(all)), make("span", {}, amount(all / 2)), make("span", {}, "0")),
      this.#plot,
      make("p", { class: "axis" }, make("span", {}, "30 min ago"), make("span", {}, "15"), make("span", {}, "now")),
      make("div", { class: "foot" }, make("p", {}, note), this.#details),
    );
    new ResizeObserver(() => this.#draw()).observe(this.#plot);
    this.#details.addEventListener("toggle", () => this.#fillTable());
    this.#plot.addEventListener("pointermove", (event) => this.#pointAt(event.clientX - this.#plot.getBoundingClientRect().left));
    for (const end of ["pointerleave", "blur"]) this.#plot.addEventListener(end, () => this.#point(null));
    this.#plot.addEventListener("keydown", (event) => this.#step(event));
  }

  show(now: number, moment: Moment | null, past: readonly Moment[]): void {
    const { all, inUse, kept } = this.#half;
    const pointOf = (each: Moment): Point => {
      const used = Math.min(all, inUse(each));
      const more = kept(each);
      return { at: each.at, inUse: used, top: more === null ? null : Math.min(all, used + more) };
    };
    this.#now = now;
    this.#points = past.filter(({ at }) => at > now - spanMs).map(pointOf);
    const last = moment && pointOf(moment);
    if (last) this.#points.push(last);
    const share = (value: number) => `${(100 * value) / all}%`;
    const top = last ? (last.top ?? last.inUse) : 0;
    setText(this.#figure, last ? amount(last.inUse) : "–");
    setText(this.#legend.inUse, last ? amount(last.inUse) : "–");
    setText(this.#legend.kept, last ? amount(top - last.inUse) : "–");
    setText(this.#legend.free, last ? amount(all - top) : "–");
    this.#parts.inUse.style.width = share(last?.inUse ?? 0);
    this.#parts.kept.style.width = share(last ? top - last.inUse : 0);
    this.#draw();
    this.#fillTable();
  }

  #x = (at: number) => (1 - (this.#now - at) / spanMs) * this.#plot.clientWidth;
  #y = (value: number) => (1 - value / this.#half.all) * height;

  #draw(): void {
    const width = this.#plot.clientWidth;
    if (width === 0) return;
    this.#drawing.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const grid = [0, 0.5, 1].map((part) => {
      const y = String(Math.min(height - 0.5, Math.max(0.5, part * height)));
      return makeDrawing("line", { class: part === 1 ? "base" : "grid", x1: "0", x2: String(width), y1: y, y2: y });
    });
    const runs: Point[][] = [];
    for (const point of this.#points) {
      const last = runs.at(-1)?.at(-1);
      if (last && point.at - last.at <= gapMs) runs.at(-1)!.push(point);
      else runs.push([point]);
    }
    const marks = runs.flatMap((points) => {
      const line = (of: (point: Point) => number) => points.map((point) => `${this.#x(point.at).toFixed(1)},${this.#y(of(point)).toFixed(1)}`);
      const inUse = line((point) => point.inUse);
      const top = line((point) => point.top ?? point.inUse);
      const [from, to] = [this.#x(points[0]!.at).toFixed(1), this.#x(points.at(-1)!.at).toFixed(1)];
      return [
        makeDrawing("path", { class: "kept", d: `M${[...top, ...inUse.toReversed()].join("L")}Z` }),
        makeDrawing("path", { class: "in-use", d: `M${from},${height}L${inUse.join("L")}L${to},${height}Z` }),
        makeDrawing("path", { class: "line", d: `M${inUse.join("L")}` }),
      ];
    });
    this.#drawing.replaceChildren(...grid, ...marks);
    this.#point(this.#pointed);
  }

  #pointAt(x: number): void {
    let nearest: Point | undefined;
    for (const point of this.#points) {
      if (!nearest || Math.abs(this.#x(point.at) - x) < Math.abs(this.#x(nearest.at) - x)) nearest = point;
    }
    this.#point(nearest?.at ?? null);
  }

  #step(event: KeyboardEvent): void {
    const step = { ArrowLeft: -6, ArrowRight: 6, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined || this.#points.length === 0) return;
    event.preventDefault();
    const last = this.#points.length - 1;
    const at = this.#points.findIndex((point) => point.at === this.#pointed);
    this.#point(this.#points[Math.min(last, Math.max(0, (at < 0 ? last : at) + step))]!.at);
  }

  #point(at: number | null): void {
    const point = this.#points.find((each) => each.at === at);
    this.#pointed = point ? point.at : null;
    this.#cross.hidden = this.#tip.hidden = !point;
    if (!point) return;
    const x = this.#x(point.at);
    this.#cross.style.left = `${x}px`;
    const { all } = this.#half;
    const line = (name: string, value: number | null) =>
      make("span", {}, make("i", { class: name }), make("b", {}, value === null ? "–" : amount(value)), ` ${name === "in-use" ? "in use" : name}${value === null ? " not known" : ""}`);
    this.#tip.replaceChildren(
      make("span", { class: "time" }, clock(point.at)),
      line("in-use", point.inUse),
      line("kept", point.top === null ? null : point.top - point.inUse),
      line("free", point.top === null ? null : all - point.top),
    );
    const isRight = x > this.#plot.clientWidth / 2;
    this.#tip.style.left = isRight ? "auto" : `${x + 10}px`;
    this.#tip.style.right = isRight ? `${this.#plot.clientWidth - x + 10}px` : "auto";
  }

  /** One for each minute, the last one first. */
  #fillTable(): void {
    if (!this.#details.open) return;
    const minutes = new Map(this.#points.map((point) => [clock(point.at), point]));
    const cell = (value: number | null) => make("td", {}, value === null ? "not known" : amount(value));
    this.#table.replaceChildren(
      ...[...minutes].toReversed().map(([time, { inUse, top }]) =>
        make("tr", {}, make("td", {}, time), cell(inUse), cell(top === null ? null : top - inUse), cell(top === null ? null : this.#half.all - top)),
      ),
    );
  }
}
