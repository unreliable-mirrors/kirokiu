// The page "Now": what the computer does, what runs and what waits, as the service tells it.

import type { Moment, Order, PageQueue, ThisComputer, ToPage } from "../service/page-protocol.ts";
import type { OlderHolder } from "../service/protocol.ts";
import { amount, clock, olderTroubles, oneLine, pauseInWords, startInWords } from "../words.ts";
import { Chart } from "./chart.ts";
import { Confirm } from "./confirm.ts";
import { Connection, type State } from "./connection.ts";
import { find, List, make, setText } from "./element.ts";
import { Output } from "./output.ts";
import { makeOlder, makeRunning, makeWaiting, type Acts } from "./runs.ts";

let computer: ThisComputer | null = null;
let charts: Chart[] = [];
let past: Moment[] = [];
let moment: Moment | null = null;
let queue: PageQueue | null = null;
/** What the service said that it is, and when that came. */
let told = { now: Date.now(), at: performance.now() };

/** By the clock of the service. It stands still without a connection, so that nothing seems to go on. */
const now = () => told.now + (connection.state === "live" ? performance.now() - told.at : 0);
const runOf = (id: number) => queue?.running.find((run) => run.id === id) ?? queue?.waiting.find((run) => run.id === id);

async function order(what: Order, done: string): Promise<void> {
  say((await connection.order(what)) ?? done);
}

const confirm = new Confirm((id) => void order({ do: "stop", run: id }, `Run ${id} was told to stop.`));
const ask = (id: number) => {
  const run = runOf(id);
  if (run) confirm.ask(run, now());
};
const acts: Acts = {
  now,
  open: (run) => output.open(run),
  stop: (run) => ask(run.id),
  toFront: (run) => void order({ do: "front", run: run.id }, `${oneLine(run.name)} goes next, as soon as there is room.`),
};
const output = new Output({ now, watch: (run) => connection.watch(run), stop: ask });

const lists = {
  running: new List(find("running"), ({ id }: PageQueue["running"][number]) => id, (run) => makeRunning(run, acts)),
  waiting: new List(find("waiting"), ({ id }: PageQueue["waiting"][number]) => id, (run) => makeWaiting(run, acts)),
  older: new List(find("older"), ({ place, pid }: OlderHolder) => `${place} ${pid}`, (holder) => makeOlder(holder, now)),
};

const pause = find<HTMLButtonElement>("pause");
pause.addEventListener("click", () => {
  const isPaused = queue?.pausedSince != null;
  void order({ do: isPaused ? "go-on" : "pause" }, isPaused ? "The queue goes on." : "The queue is paused. What runs goes on.");
});

const toast = find("toast");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function say(text: string): void {
  setText(toast, text);
  // Above an open dialog too.
  toast.hidePopover();
  toast.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.hidePopover(), 6_000);
}

const connection = new Connection(showState, hear);

function hear(message: ToPage): void {
  switch (message.type) {
    case "welcome":
      ({ computer, past } = message);
      charts = chartsOf(computer);
      output.again();
      return;
    case "now":
      told = { now: message.now, at: performance.now() };
      moment = message.moment;
      return show();
    case "past":
      past = [...past, message.moment].filter(({ at }) => at > message.moment.at - 30 * 60 * 1000);
      return;
    case "queue":
      told = { now: message.now, at: performance.now() };
      queue = message.queue;
      return show();
    case "run":
    case "output":
    case "over":
      return output.hear(message);
  }
}

function chartsOf({ processors, memoryGiB, spareGiB }: ThisComputer): Chart[] {
  return [
    new Chart(find("processors"), {
      title: "Processor",
      unit: "processors",
      all: processors,
      note: "In use by all programs of this computer.",
      inUse: (each) => each.processors,
      kept: (each) => each.kept && each.kept.processors,
    }),
    new Chart(find("memory"), {
      title: "Memory",
      unit: "GiB",
      all: memoryGiB,
      note: `In use by all programs of this computer. ${amount(spareGiB)} GiB always stay free of runs.`,
      inUse: (each) => each.memoryGiB,
      kept: (each) => each.kept && each.kept.memoryGiB,
    }),
  ];
}

const words: Record<State, string> = { connecting: "Connecting", live: "Live", lost: "No connection", locked: "Not let in" };

function showState(state: State): void {
  const isLive = state === "live";
  find("link").dataset.state = state;
  setText(find("link-text"), words[state]);
  document.body.classList.toggle("old", !isLive);
  // What is old can be read, but nobody can act on it.
  find("main").inert = !isLive;
  pause.disabled = !isLive;
  if (!isLive) output.lose();
  show();
}

function show(): void {
  showStatement();
  if (!queue || !computer) return;
  const { running, waiting, more, older } = queue;
  find("main").hidden = false;
  const holders = older?.holders ?? [];
  lists.running.show(running);
  lists.waiting.show(waiting);
  lists.older.show(holders);
  setText(find("running-count"), running.length > 0 ? String(running.length) : "");
  setText(find("waiting-count"), waiting.length > 0 ? String(waiting.length + more) : "");
  find("running-none").hidden = running.length + holders.length > 0;
  find("waiting-none").hidden = waiting.length > 0;
  find("waiting-more").hidden = more === 0;
  setText(find("waiting-more"), `And ${more} more. kirokiu queue shows them all.`);
  for (const chart of charts) chart.show(now(), moment, past);
  const isLive = connection.state === "live";
  confirm.update((id) => isLive && runOf(id) !== undefined && runOf(id)!.stoppingSince === null);
  if (isLive) output.update(runOf(output.id ?? 0));
  setText(pause, queue.pausedSince === null ? "Pause the queue" : "Let it go on");
  pause.classList.toggle("sure", queue.pausedSince !== null);
}

interface Notice {
  kind: "critical" | "warning" | "info";
  text: string;
}

function showStatement(): void {
  const { state } = connection;
  let statement = words[state];
  let next = "";
  if (state === "live" && queue) {
    const { running, waiting, more, pausedSince, older } = queue;
    const waits = waiting.length + more;
    const counts = [running.length > 0 ? `${running.length} running` : "", waits > 0 ? `${waits} waiting` : ""].filter(Boolean);
    statement = pausedSince !== null ? ["Paused", ...counts].join(", ") : counts.join(", ") || "Nothing runs";
    const first = waiting[0];
    if (first && first.expectedStart !== null) next = `First in line is ${oneLine(first.name)}: ${startInWords(first.expectedStart, now())}.`;
    else if (counts.length === 0 && (older?.holders.length ?? 0) === 0 && noticesFor(state).length === 0) {
      next = "The computer is free. Whoever comes now starts at once.";
    }
  }
  setText(find("statement"), statement);
  setText(find("next"), next);
  document.title = state === "connecting" ? "kirokiu" : `${statement} – kirokiu`;
  showNotices(noticesFor(state));
}

function noticesFor(state: State): Notice[] {
  const old = queue ? ` Below is how it was at ${clock(told.now)}.` : "";
  if (state === "lost") {
    const text = `The service doesn't answer. What runs goes on, and the next command that needs the service starts it.${old}`;
    return [{ kind: "critical", text }];
  }
  if (state === "locked") {
    const text = `The service was started anew, and doesn't know this browser yet. In a terminal: kirokiu open. Then this page goes on by itself.${old}`;
    return [{ kind: "critical", text }];
  }
  if (!queue) return [];
  const notices: Notice[] = [];
  if (queue.pausedSince !== null) notices.push({ kind: "warning", text: pauseInWords(queue.pausedSince) });
  if (moment && moment.freeMemoryGiB < 1) {
    notices.push({ kind: "critical", text: `Only ${amount(moment.freeMemoryGiB)} GiB of memory are free, so nothing new starts.` });
  }
  if (queue.beginning) notices.push({ kind: "info", text: "The service has just started: nobody new goes for a few seconds." });
  for (const text of queue.older ? olderTroubles(queue.older, null) : []) notices.push({ kind: "warning", text: oneLine(text, 500) });
  return notices;
}

function showNotices(notices: Notice[]): void {
  const root = find("notices");
  while (root.children.length > notices.length) root.lastElementChild!.remove();
  while (root.children.length < notices.length) root.append(make("p"));
  notices.forEach(({ kind, text }, i) => {
    const line = root.children[i] as HTMLElement;
    line.dataset.kind = kind;
    setText(line, text);
  });
}
