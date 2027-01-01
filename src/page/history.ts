// The page "History": what the heavy work costs, and where time is lost. What it shows is in its address, and the
// service is asked for it over the same connection as everything else. It doesn't change by itself, and says how old it is.

import type { AllHistory, HistoryAnswer, Period, SortHistory, SortPeriod, ToPage } from "../service/page-protocol.ts";
import { amount, clock, exactTime, oneLine } from "../words.ts";
import { Connection, type State } from "./connection.ts";
import { find, make, setText } from "./element.ts";
import { count, gib, inAll, many, off } from "./figures.ts";
import { Output } from "./output.ts";
import { addressOf, readPlace, usualPlace, type Place } from "./place.ts";
import { makeExpected, makeLast, makeSorts } from "./tables.ts";
import { Timeline } from "./timeline.ts";

/** So many sorts are shown at first. */
const firstSorts = 15;

let place = readPlace(location.search);
let answer: HistoryAnswer | null = null;
let question = 0;
let hasFailed = false;
let isWhole = false;

const output = new Output({ now: Date.now, watch: (run) => connection.watch(run), stop: null });

const charts = {
  hours: new Timeline<Period>(find("hours"), {
    title: "Time spent",
    note: "Of all runs together, so a day can have more than 24 hours. Each counts where it ended.",
    marks: "columns",
    kind: "time",
    series: [
      { name: "ran", label: "Running", of: ({ ranMs }) => ranMs },
      { name: "waited", label: "Waiting", of: ({ waitedMs }) => waitedMs },
    ],
    write: inAll,
  }),
  counts: new Timeline<Period>(find("counts"), {
    title: "Runs",
    note: "Those that started and ended.",
    marks: "columns",
    kind: "count",
    series: [
      { name: "passed", label: "Passed", of: ({ passed }) => passed },
      { name: "cut-short", label: "Stopped or lost", of: ({ cutShort }) => cutShort },
      { name: "failed", label: "Failed", of: ({ failed }) => failed },
    ],
    write: count,
  }),
};
const ofPeriod = ({ runs, failed }: SortPeriod) => `${many("run", runs)}${failed > 0 ? `, ${count(failed)} failed` : ""}`;
const sortCharts = {
  times: new Timeline<SortPeriod>(find("times"), {
    title: "Time",
    note: "The median of those that passed, and of what was expected of them.",
    marks: "lines",
    kind: "time",
    series: [
      { name: "real", label: "Took", of: ({ ms }) => ms },
      { name: "expected", label: "Expected", of: ({ expectedMs }) => expectedMs },
    ],
    write: exactTime,
    more: ofPeriod,
  }),
  peaks: new Timeline<SortPeriod>(find("peaks"), {
    title: "Peak memory, in GiB",
    note: "The highest of all, and the median of what was expected.",
    marks: "lines",
    kind: "memory",
    series: [
      { name: "real", label: "Needed", of: ({ memoryGiB }) => memoryGiB },
      { name: "expected", label: "Expected", of: ({ expectedMemoryGiB }) => expectedMemoryGiB },
    ],
    write: gib,
    more: ofPeriod,
  }),
  works: new Timeline<SortPeriod>(find("works"), {
    title: "Time for 1 of --work",
    note: "The median of those that passed and said how much there was to do.",
    marks: "lines",
    kind: "time",
    series: [{ name: "real", label: "Took", of: ({ msOfWork }) => msOfWork }],
    write: exactTime,
    more: ofPeriod,
  }),
};

const filters = {
  days: find<HTMLSelectElement>("days"),
  project: find<HTMLSelectElement>("project"),
  requester: find<HTMLSelectElement>("requester"),
};
find("filters").addEventListener("submit", (event) => event.preventDefault());
filters.days.addEventListener("change", () => go({ ...place, days: filters.days.value === "" ? null : Number(filters.days.value) }));
filters.project.addEventListener("change", () => go({ ...place, project: filters.project.value || null, sort: null }));
filters.requester.addEventListener("change", () => go({ ...place, requester: filters.requester.value || null }));
find("clear").addEventListener("click", () => go({ ...place, project: null, requester: null, sort: null }));
find("again").addEventListener("click", ask);
addEventListener("popstate", () => {
  place = readPlace(location.search);
  find<HTMLDialogElement>("output").close();
  ask();
});

const connection = new Connection(showState, hear);

/** Shows something else, and the back button leads back. */
function go(next: Place): void {
  place = next;
  isWhole = false;
  history.pushState(null, "", addressOf(place));
  ask();
}

/** A link stays a link: with a key held it opens in another tab. */
function follow(next: Place, event: MouseEvent): void {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  go(next);
}

function ask(): void {
  showFilters();
  if (connection.state !== "live") return;
  const { days, project, requester, sort } = place;
  connection.look(++question, { days, project, requester, sort });
  // What is there stays until the answer comes.
  document.body.classList.add("asking");
}

function hear(message: ToPage): void {
  switch (message.type) {
    case "welcome":
      output.again();
      return ask();
    case "history": {
      if (message.question !== question) return;
      const before = answer?.type;
      document.body.classList.remove("asking");
      hasFailed = message.answer === null;
      answer = message.answer ?? answer;
      show();
      // What had the focus may be gone.
      if (before !== undefined && before !== answer?.type) {
        scrollTo(0, 0);
        find("statement").focus({ preventScroll: true });
      }
      return;
    }
    case "run":
    case "output":
    case "over":
      return output.hear(message);
  }
}

const words: Record<State, string> = { connecting: "Connecting", live: "Connected", lost: "No connection", locked: "Not let in" };

function showState(state: State): void {
  const isLive = state === "live";
  find("link").dataset.state = state;
  setText(find("link-text"), words[state]);
  document.body.classList.toggle("old", !isLive);
  document.body.classList.remove("asking");
  find("main").inert = !isLive;
  for (const each of [...Object.values(filters), find<HTMLButtonElement>("again"), find<HTMLButtonElement>("clear")]) each.disabled = !isLive;
  if (!isLive) output.lose();
  show();
}

const spans: [days: number | null, name: string][] = [
  [1, "Today"],
  [7, "Last 7 days"],
  [30, "Last 30 days"],
  [90, "Last 90 days"],
  [365, "Last 365 days"],
  [null, "Ever"],
];
const spanOf = (days: number | null) => spans.find(([each]) => each === days)?.[1] ?? `Last ${days} days`;

function showFilters(): void {
  const { days, project, requester } = place;
  const choices = spans.some(([each]) => each === days) ? spans : [...spans, [days, spanOf(days)] as const];
  fill(filters.days, choices.map(([each, name]) => [each === null ? "" : String(each), name]), days === null ? "" : String(days));
  const named = (names: readonly string[], chosen: string | null, all: string) => {
    const known = chosen !== null && !names.includes(chosen) ? [...names, chosen] : names;
    return [["", all], ...known.map((name) => [name, oneLine(name)])] as [string, string][];
  };
  fill(filters.project, named(answer?.projects ?? [], project, "All"), project ?? "");
  fill(filters.requester, named(answer?.requesters ?? [], requester, "Anybody"), requester ?? "");
  find("clear").hidden = project === null && requester === null;
}

/** Only if they changed, as it would close a list that is open. */
function fill(select: HTMLSelectElement, choices: (readonly [value: string, name: string])[], chosen: string): void {
  const text = JSON.stringify(choices);
  if (select.dataset.choices !== text) {
    select.replaceChildren(...choices.map(([value, name]) => make("option", { attributes: { value } }, name)));
    select.dataset.choices = text;
  }
  select.value = chosen;
}

function show(): void {
  showFilters();
  showNotice();
  const { state } = connection;
  if (!answer || state !== "live") {
    setText(find("statement"), words[state]);
    setText(find("next"), state === "live" ? "Looking through the past." : "");
  }
  if (!answer) return;
  setText(find("as-of"), `As of ${clock(answer.now)}`);
  const isEmpty = answer.totals.runs + answer.totals.gaveUp === 0;
  find("main").hidden = isEmpty;
  find("all").hidden = answer.type !== "all";
  find("one").hidden = answer.type !== "sort";
  showBack(answer);
  if (!isEmpty) {
    if (answer.type === "all") showAll(answer);
    else showOne(answer);
  }
  if (state === "live") showStatement(answer);
}

function showNotice(): void {
  const { state } = connection;
  const old = answer ? ` Below is how it was at ${clock(answer.now)}.` : "";
  const text = {
    connecting: null,
    live: hasFailed ? `The history couldn't be read. There is more in service.log.${old}` : null,
    lost: `The service doesn't answer. The next command that needs it starts it.${old}`,
    locked: `The service was started anew, and doesn't know this browser yet. In a terminal: kirokiu open. Then this page goes on by itself.${old}`,
  }[state];
  const root = find("notices");
  if (text === root.textContent) return;
  root.replaceChildren(...(text === null ? [] : [make("p", { attributes: { "data-kind": "critical" } }, text)]));
}

/** In words that go on after "ended". */
const inSpan = (days: number | null) => (days === null ? "so far" : days === 1 ? "today" : `in the last ${days} days`);

function showStatement({ totals, projects, ...rest }: HistoryAnswer): void {
  const { runs, failed, ranMs, waitedMs, slept, gaveUp, gaveUpMs } = totals;
  const isFiltered = place.project !== null || place.requester !== null;
  const gaveUpText = gaveUp === 0 ? "" : ` ${many("more run", gaveUp).replace("more runs", "more")} gave up waiting, after ${inAll(gaveUpMs)} in all.`;
  const ended = `${many("run", runs)} ended ${inSpan(place.days)}, ${failed === 0 ? "and none failed" : `${count(failed)} of them failed`}.`;
  let statement = `${inAll(ranMs)} running, ${inAll(waitedMs)} waiting`;
  const sleptText = slept === 0 ? "" : ` The computer slept during ${count(slept)} of them, so how long ${slept === 1 ? "that one" : "those"} took isn't known and is left out.`;
  let next = ended + sleptText + gaveUpText;
  if (rest.type === "sort") {
    statement = oneLine(rest.name);
    next = `Of ${oneLine(rest.project)}. ${ended} They ran for ${inAll(ranMs)} and waited for ${inAll(waitedMs)} in all.${sleptText}${gaveUpText}`;
    if (runs === 0) next = `Of ${oneLine(rest.project)}. None ended ${inSpan(place.days)}.${gaveUpText}`;
  } else if (runs === 0) {
    statement = projects.length === 0 ? "No history yet" : "Nothing ended";
    next = projects.length === 0 ? "It begins with the first run that ends." : `No run ended ${inSpan(place.days)}${isFiltered ? " that fits" : ""}.${gaveUpText}`;
  } else {
    const first = rest.sorts[0]!;
    if (rest.sorts.length > 1) next += ` Most of the time went to ${oneLine(first.name)} of ${oneLine(first.project)}: ${inAll(first.ranMs)}.`;
  }
  // A number stays on the line of what it is.
  const together = (part: string) => (part.length < 18 ? part.replaceAll(" ", "\u00a0") : part);
  setText(find("statement"), rest.type === "all" ? statement.split(", ").map(together).join(", ") : statement);
  find("statement").classList.toggle("of-sort", rest.type === "sort");
  setText(find("next"), next);
}

function showBack({ type }: HistoryAnswer): void {
  const back = find("back");
  back.hidden = type !== "sort";
  const all = { ...place, sort: null };
  back.replaceChildren(make("a", { attributes: { href: addressOf(all) }, onClick: (event) => follow(all, event) }, "All sorts of runs"));
}

function showAll(all: AllHistory): void {
  for (const chart of Object.values(charts)) chart.show(all.step, all.periods);
  showSorts(all);
  find("expected").replaceChildren(...makeExpected(all.expectations));
}

function showSorts(all: AllHistory): void {
  const { sorts, moreSorts } = all;
  const placeOf = ({ project, name }: { project: string; name: string }): Place => ({ ...place, sort: { project, name } });
  const table = makeSorts(sorts, isWhole ? Infinity : firstSorts, place.order, place.isUp, {
    addressOf: (sort) => addressOf(placeOf(sort)),
    open: (sort, event) => follow(placeOf(sort), event),
    orderBy(order) {
      // The most first, and names from A on.
      place = { ...place, order, isUp: order === place.order ? !place.isUp : order === "name" };
      history.replaceState(null, "", addressOf(place));
      showSorts(all);
      document.querySelector<HTMLElement>(`#sorts [data-order="${order}"]`)?.focus();
    },
  });
  const rest = sorts.length - firstSorts;
  const more = make("button", {
    onClick: () => {
      isWhole = true;
      showSorts(all);
      document.querySelectorAll<HTMLElement>("#sorts tbody a")[firstSorts]?.focus();
    },
  }, `Show ${count(rest)} more`);
  const shown = isWhole || rest <= 0;
  const left = shown && moreSorts > 0 ? make("p", { class: "nothing small" }, `And ${count(moreSorts)} more that took less time.`) : null;
  find("sorts").replaceChildren(table, ...(shown ? [] : [more]), ...(left ? [left] : []));
  setText(find("sorts-count"), count(sorts.length + moreSorts));
}

function showOne(sort: SortHistory): void {
  const { statistics, step, periods, runs, moreRuns } = sort;
  const tile = (name: string, value: string | null, note: string) =>
    make("li", { class: "card" }, make("span", {}, name), make("strong", {}, value ?? "–"), make("small", {}, value === null ? "Not known yet" : note));
  const resting = (known: { runs: number } | null | undefined, how: string) => `${how} the last ${known?.runs === 1 ? "one" : (known?.runs ?? 0)}`;
  const { ms, processors, memoryGiB, waitedMs } = statistics ?? {};
  const tiles = [
    tile("Time", ms?.usual ? exactTime(ms.usual.value) : null, resting(ms?.usual, "Median of")),
    tile("Processors", processors?.usual ? amount(processors.usual.value) : null, resting(processors?.usual, "Median of")),
    tile("Peak memory", memoryGiB?.usual ? gib(memoryGiB.usual.value) : null, resting(memoryGiB?.usual, "Highest of")),
    tile("Waited", waitedMs ? exactTime(waitedMs.value) : null, resting(waitedMs, "Median of")),
    tile("Expected time was off by", ms?.off ? off(ms.off.value) : null, resting(ms?.off, "Median of")),
  ];
  find("tiles").replaceChildren(...tiles);
  for (const [name, chart] of Object.entries(sortCharts)) {
    chart.isHidden = name === "works" && periods.every(({ msOfWork }) => msOfWork === null);
    chart.show(step, periods);
  }
  find("last").replaceChildren(makeLast(runs, (run) => output.open(run)));
  setText(find("last-count"), moreRuns > 0 ? `${count(runs.length)} of ${count(runs.length + moreRuns)}` : count(runs.length));
}

// An address that says nothing the page can use shows what the page shows.
if (addressOf(place) === addressOf(usualPlace) && location.search) history.replaceState(null, "", addressOf(place));
showFilters();
