// Asks before a run is stopped, and says exactly which one and what will happen.

import type { PageRunning, PageWaiting } from "../service/page-protocol.ts";
import { duration, oneLine } from "../words.ts";
import { find, make } from "./element.ts";

type Shown = PageRunning | PageWaiting;

export class Confirm {
  readonly #dialog = find<HTMLDialogElement>("confirm");
  readonly #stop: (id: number) => void;
  #id: number | null = null;

  constructor(stop: (id: number) => void) {
    this.#stop = stop;
    this.#dialog.addEventListener("close", () => (this.#id = null));
    this.#dialog.addEventListener("click", (event) => event.target === this.#dialog && this.#dialog.close());
  }

  ask(run: Shown, now: number): void {
    const { question, lines, yes, no } = wordsFor(run, now);
    this.#id = run.id;
    const keep = make("button", { onClick: () => this.#dialog.close() }, no);
    const stop = make("button", {
      class: "danger sure",
      onClick: () => {
        this.#dialog.close();
        this.#stop(run.id);
      },
    }, yes);
    this.#dialog.replaceChildren(
      make("h2", { attributes: { id: "confirm-title" } }, question),
      make("p", { class: "which" }, `Run ${run.id} of ${oneLine(run.project)}${run.requester === null ? "" : `, asked by ${oneLine(run.requester)}`}`),
      make("p", { class: "folder" }, oneLine(run.folder, 300)),
      ...lines.map((line) => make("p", {}, line)),
      make("div", { class: "acts" }, keep, stop),
    );
    if (!this.#dialog.open) this.#dialog.showModal();
    keep.focus();
  }

  /** What it asks about is over, has changed, or can't be reached: then the question makes no sense any more. */
  update(isStillThere: (id: number) => boolean): void {
    if (this.#id !== null && !isStillThere(this.#id)) this.#dialog.close();
  }
}

export function wordsFor(run: Shown, now: number) {
  const name = `“${oneLine(run.name)}”`;
  const isRunning = "startedAt" in run;
  if (run.hold && isRunning) {
    return {
      question: `Take back the turn of ${name}?`,
      lines: [
        "A script keeps this turn and does its work itself. Kirokiu can't end that work, and the script may not notice.",
        "The queue goes on as if it were over. What the script does then runs beside the others, until you end it yourself.",
      ],
      yes: "Take it back",
      no: "Leave it",
    };
  }
  return {
    question: `Stop ${name}?`,
    lines: [
      isRunning
        ? `It has run for ${duration(now - run.startedAt)}. Its command and all that it started are ended, and it can't go on later.`
        : "It waits, and hasn't started. It loses its place, and whoever asked for it hears that a person stopped it.",
    ],
    yes: "Stop it",
    no: isRunning ? "Let it run" : "Let it wait",
  };
}
