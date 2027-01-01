// The output of one run, as it comes. It is only ever text, and only the end of it is kept here: a page that had to
// show 50 MB would stand still.

import type { PageRunning, PageWaiting, ToPage } from "../service/page-protocol.ts";
import type { OneRun } from "../service/protocol.ts";
import { clock, duration, endInWords, oneLine, startInWords } from "../words.ts";
import { find, make, setText } from "./element.ts";
import { upper } from "./runs.ts";
import { OutputText } from "./text.ts";

const mostCharacters = 300_000;

export interface OutputActs {
  now(): number;
  watch(run: number | null): void;
  /** Null where only what is over is shown. */
  stop: ((id: number) => void) | null;
}

export class Output {
  readonly #dialog = find<HTMLDialogElement>("output");
  readonly #acts: OutputActs;
  readonly #title = make("h2", { attributes: { id: "output-title" } });
  readonly #about = make("dl");
  readonly #state = make("p", { class: "state" });
  readonly #earlier = make("p", { class: "earlier" });
  readonly #text = make("pre", { attributes: { tabindex: "0", "aria-label": "Output" } });
  readonly #down = make("button", { class: "down", onClick: () => this.#toEnd() }, "To the end");
  readonly #stop = make("button", { class: "danger", onClick: () => this.#id !== null && this.#acts.stop?.(this.#id) });
  #cleaner = new OutputText();
  #id: number | null = null;
  #length = 0;
  #isFollowing = true;
  #isOver = false;

  constructor(acts: OutputActs) {
    this.#acts = acts;
    this.#stop.hidden = acts.stop === null;
    const close = make("button", { onClick: () => this.#dialog.close() }, "Close");
    this.#dialog.append(
      make("header", {}, this.#title, this.#stop, close),
      this.#state,
      this.#about,
      make("div", { class: "text" }, this.#earlier, this.#text, this.#down),
    );
    this.#dialog.addEventListener("close", () => {
      this.#id = null;
      this.#clear();
      acts.watch(null);
    });
    // Beside it.
    this.#dialog.addEventListener("click", (event) => event.target === this.#dialog && this.#dialog.close());
    this.#text.addEventListener("scroll", () => {
      const { scrollHeight, scrollTop, clientHeight } = this.#text;
      this.#isFollowing = scrollHeight - scrollTop - clientHeight < 40;
      this.#down.hidden = this.#isFollowing;
    });
  }

  /** Of the run that it shows. */
  get id(): number | null {
    return this.#id;
  }

  open({ id, name }: Pick<PageRunning | PageWaiting, "id" | "name">): void {
    this.#id = id;
    this.#clear();
    setText(this.#title, oneLine(name, 300));
    setText(this.#state, "");
    this.#about.replaceChildren();
    this.#dialog.showModal();
    this.#text.focus();
    this.#acts.watch(id);
  }

  /** After a new connection everything comes once more. */
  again(): void {
    if (this.#id === null || this.#isOver) return;
    this.#clear();
    this.#acts.watch(this.#id);
  }

  #clear(): void {
    this.#cleaner = new OutputText();
    this.#text.replaceChildren();
    this.#length = 0;
    this.#isOver = false;
    this.#earlier.hidden = this.#down.hidden = this.#isFollowing = true;
  }

  /** What the lists say of it, once a second. Undefined if it is in none any more: then its end comes by itself. */
  update(run: PageRunning | PageWaiting | undefined): void {
    if (this.#id === null || !run) return;
    const now = this.#acts.now();
    const isStopping = run.stoppingSince !== null;
    this.#stop.hidden = false;
    this.#stop.disabled = isStopping;
    setText(this.#stop, isStopping ? "Stopping" : run.hold && "startedAt" in run ? "Take back" : "Stop");
    if (!("startedAt" in run)) {
      this.#say("waiting", `It waits at place ${run.place ?? "–"}, and has printed nothing yet. Expected start: ${startInWords(run.expectedStart, now)}.`);
    } else if (run.hold) {
      this.#say("running", "A script keeps this turn and does its work itself, so kirokiu has none of its output.");
    } else {
      this.#say("running", `It runs since ${clock(run.startedAt)}, for ${duration(now - run.startedAt)}.`);
    }
  }

  /** Without a connection nothing more comes, and it can't be stopped. */
  lose(): void {
    if (this.#id === null || this.#isOver) return;
    this.#stop.disabled = true;
    this.#say("lost", `There is no connection. This is how far it came until ${clock(this.#acts.now())}.`);
  }

  #say(state: string, text: string): void {
    this.#state.dataset.state = state;
    setText(this.#state, text);
  }

  hear(message: Extract<ToPage, { type: "run" | "output" | "over" }>): void {
    if (message.type === "output") {
      if (message.run === this.#id) this.#add(message.text, message.isCut);
    } else if (message.run?.id === this.#id) {
      if (message.type === "run") this.#describe(message.run);
      else this.#end(message.run, message.hasOutput);
    }
  }

  #describe(run: OneRun): void {
    const line = (name: string, text: string | null) =>
      text === null || text === "" ? [] : [make("dt", {}, name), make("dd", {}, oneLine(text, 2_000))];
    this.#about.replaceChildren(
      ...line("Command", run.command.join(" ")),
      ...line("Folder", run.folder),
      ...line("Project", run.branch === null ? run.project : `${run.project}, branch ${run.branch}`),
      ...line("Asked by", run.requester),
      ...line("Run", String(run.id)),
    );
  }

  #add(piece: string, isCut: boolean): void {
    if (isCut) this.#clear();
    const text = this.#cleaner.add(piece);
    if (text) this.#text.append(make("span", {}, text));
    this.#length += text.length;
    let isShorter = isCut;
    while (this.#length > mostCharacters && this.#text.children.length > 1) {
      const first = this.#text.firstElementChild!;
      this.#length -= first.textContent!.length;
      first.remove();
      isShorter = true;
    }
    if (isShorter) {
      this.#earlier.hidden = false;
      setText(this.#earlier, `Only the end is shown here. For all of it: kirokiu tail --all ${this.#id}`);
    }
    if (this.#isFollowing) this.#toEnd();
  }

  #toEnd(): void {
    this.#isFollowing = true;
    this.#down.hidden = true;
    this.#text.scrollTop = this.#text.scrollHeight;
  }

  #end(run: OneRun, hasOutput: boolean): void {
    this.#isOver = this.#stop.hidden = true;
    if (!("endedAt" in run)) return;
    const more = hasOutput || run.hold || run.startedAt === null ? "" : " Its output isn't there any more.";
    this.#say(run.state, `${upper(endInWords(run))}.${more}`);
  }
}
