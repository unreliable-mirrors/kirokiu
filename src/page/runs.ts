// The runs as the page lists them. Everything that comes from a run is text, on one line, and cut where it is too long.

import type { PageRunning, PageWaiting } from "../service/page-protocol.ts";
import type { OlderHolder } from "../service/protocol.ts";
import { amount, clock, duration, flagInWords, olderInWords, oneLine, reasonInWords, startInWords } from "../words.ts";
import { make, setText, type Row } from "./element.ts";

type Shown = PageRunning | PageWaiting;

export interface Acts {
  now(): number;
  open(run: Shown): void;
  stop(run: Shown): void;
  toFront(run: PageWaiting): void;
}

/** How long a run may take to end before the page says that it takes long. Its command is ended by force after 2 s. */
const slowStopMs = 15_000;

function makeHead(first: Shown, acts: Acts, current: () => Shown) {
  const { id, name, project, folder, requester, kind, hold } = first;
  const title = make("button", { class: "name", onClick: () => acts.open(current()) }, oneLine(name));
  title.setAttribute("aria-label", `${oneLine(name)}, run ${id}: show its output`);
  const chips = [
    kind === "ordinary" ? null : make("span", { class: "chip" }, kind),
    hold ? make("span", { class: "chip", title: "A script keeps this turn and does its work itself" }, "hold") : null,
  ];
  return make(
    "div",
    { class: "who" },
    make("h3", {}, title, ...chips),
    make("p", {}, make("b", {}, oneLine(project)), ` · run ${id}${requester === null ? "" : ` · asked by ${oneLine(requester)}`}`),
    make("p", { class: "folder" }, oneLine(folder, 300)),
  );
}

/** A number beside how much was expected, with a small bar. */
function makeUse(unit: string) {
  const value = make("b");
  const rest = make("span");
  const bar = make("i");
  const element = make("div", { class: "use" }, make("p", {}, value, rest), make("div", { class: "bar" }, bar));
  return {
    element,
    update(now: number | null, expected: number) {
      setText(value, now === null ? "–" : amount(now));
      setText(rest, ` of ${amount(expected)} ${unit}`);
      bar.style.width = `${Math.min(100, (100 * (now ?? 0)) / Math.max(0.01, expected))}%`;
    },
  };
}

/** What is said about a run that was asked to end, or null. */
function stoppingInWords({ stoppingSince, hold }: Shown, now: number): string | null {
  if (stoppingSince === null) return null;
  if (now - stoppingSince < slowStopMs) return hold ? "gives its turn back" : "is ending";
  return `was asked to end at ${clock(stoppingSince)}, and is still there. Its program may hang, or be of an older kirokiu`;
}

export function makeRunning(first: PageRunning, acts: Acts): Row<PageRunning> {
  let run = first;
  const took = make("b");
  const of = make("span");
  const rest = make("p", { class: "rest" });
  const done = make("i", { class: "done" });
  const late = make("i", { class: "late" });
  const processors = makeUse("processors");
  const memory = makeUse("GiB");
  const flags = make("ul", { class: "flags" });
  const stop = make("button", { class: "danger", onClick: () => acts.stop(run) });
  const element = make(
    "li",
    {},
    makeHead(first, acts, () => run),
    make("div", { class: "progress" }, make("p", { class: "time" }, took, of), make("div", { class: "track" }, done, late), rest),
    make("div", { class: "uses" }, processors.element, memory.element),
    make("div", { class: "acts" }, stop),
    flags,
  );
  return {
    element,
    update(next) {
      run = next;
      const now = acts.now();
      const { startedAt, expected, expectedEnd, hold } = run;
      const ms = Math.max(0, now - startedAt);
      const isLate = ms > expected.ms;
      setText(took, upper(duration(ms)));
      setText(of, ` of about ${duration(expected.ms)}`);
      setText(rest, isLate ? `later than expected, maybe ${duration(expectedEnd - now)} more` : `about ${duration(expectedEnd - now)} left`);
      const whole = Math.max(ms, expected.ms, 1);
      done.style.width = `${(100 * Math.min(ms, expected.ms)) / whole}%`;
      // Amber only from where it is flagged: many are a little late.
      late.classList.toggle("flagged", run.flags.some(({ type }) => type === "late"));
      late.style.width = isLate ? `${(100 * (ms - expected.ms)) / whole}%` : "0";
      processors.update(run.processors, expected.processors);
      memory.update(run.memoryGiB, expected.memoryGiB);
      const stopping = stoppingInWords(run, now);
      setText(stop, stopping ? "Stopping" : hold ? "Take back" : "Stop");
      stop.setAttribute("aria-label", `${hold ? "Take back the turn of" : "Stop"} ${oneLine(run.name)}, run ${run.id}`);
      stop.disabled = stopping !== null;
      showLines(flags, [...(stopping ? [stopping] : []), ...run.flags.map((flag) => flagInWords(flag, now))].map(upper));
    },
  };
}

function showLines(list: HTMLElement, lines: string[]): void {
  list.hidden = lines.length === 0;
  while (list.children.length > lines.length) list.lastElementChild!.remove();
  while (list.children.length < lines.length) list.append(make("li"));
  lines.forEach((line, i) => setText(list.children[i]!, line));
}

export function makeWaiting(first: PageWaiting, acts: Acts): Row<PageWaiting> {
  let run = first;
  const place = make("p", { class: "place" });
  const why = make("p", { class: "why" });
  const start = make("p", { class: "start" });
  const front = make("button", { onClick: () => acts.toFront(run) }, "To the front");
  front.setAttribute("aria-label", `Move ${oneLine(first.name)}, run ${first.id}, to the front`);
  const stop = make("button", { class: "danger", onClick: () => acts.stop(run) });
  stop.setAttribute("aria-label", `Stop ${oneLine(first.name)}, run ${first.id}`);
  const element = make(
    "li",
    {},
    place,
    makeHead(first, acts, () => run),
    make("div", { class: "reason" }, start, why),
    make("div", { class: "acts" }, front, stop),
  );
  return {
    element,
    update(next) {
      run = next;
      const now = acts.now();
      setText(place, run.place === null ? "–" : String(run.place));
      const reasons = run.reasons.map(reasonInWords).join(", and ");
      const stopping = stoppingInWords(run, now);
      setText(why, upper(stopping ?? (run.place === null ? "it is just coming back after a restart of the service" : reasons)));
      setText(start, run.expectedStart === null ? "Start not known yet" : upper(startInWords(run.expectedStart, now)));
      front.disabled = run.place === null || run.place === 1 || stopping !== null;
      setText(stop, stopping ? "Stopping" : "Stop");
      stop.disabled = stopping !== null;
    },
  };
}

export const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Somebody in the older queue. Kirokiu knows little of it, and can't end it. */
export function makeOlder(_: OlderHolder, now: () => number): Row<OlderHolder> {
  const element = make("li");
  return { element, update: (holder) => setText(element, upper(olderInWords({ ...holder, label: oneLine(holder.label) }, now()))) };
}
