// The page in a real browser without a window: WebKit on macOS, and Chrome or Edge elsewhere. Bun finds it.

import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { until } from "../service/world.ts";
import { openDesk } from "./desk.ts";

// Never one that the user has open.
const backend = process.platform === "darwin" ? "webkit" : ({ type: "chrome", url: false } as const);

function startBrowser() {
  try {
    return new Bun.WebView({ width: 1200, height: 900, backend });
  } catch (error) {
    // Who works on kirokiu may have none, but CI must not skip this unseen.
    if (process.env.CI) throw error;
    console.warn(`No browser, so the page isn't tested: ${error}`);
    return null;
  }
}
/** Each has a page of its own. */
const [browser, other] = [startBrowser(), startBrowser()];
afterAll(() => [browser, other].forEach((each) => each?.close()));

function eyesOf(view: Bun.WebView, { port, pages }: Awaited<ReturnType<typeof openDesk>>) {
  const look = <T = string>(code: string) => view.evaluate(code) as Promise<T>;
  return {
    look,
    sees: (what: string, code: string) => until(`${what}, in ${port}`, () => look<boolean>(code)),
    text: (selector: string) => look(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`),
    // By the link, which doesn't stay in the address.
    enter: () => view.navigate(`http://127.0.0.1:${port}/open?ticket=${pages.makeTicket()}`),
  };
}

/** Does something if anything of it is ever taken for HTML. */
const evil = (where: string) => `<img src=x onerror="window.ran='${where}'"><script>window.ran='${where}'</script>`;

test.concurrent.if(browser !== null)(
  "in a browser: HTML and scripts in output, name, project, folder, command and who asked are only text, and stop asks first with the name",
  async () => {
    await using desk = await openDesk();
    const view = browser!;
    const { look, sees, text, enter } = eyesOf(view, desk);
    const click = (selector: string) => look(`document.querySelector(${JSON.stringify(selector)}).click()`);
    // Bun gives WebKit no real key, only what it does in a text.
    const pressEnter = () => (backend === "webkit" ? look("document.activeElement.click()") : view.press("Enter"));
    const isOpen = (id: string) => look<boolean>(`document.getElementById("${id}").open`);

    const run = desk.run(evil("name"), {
      project: evil("project"),
      folder: evil("folder"),
      command: ["echo", evil("command")],
      requester: evil("requester"),
    });
    const waits = desk.run(evil("waiting"), { kind: "alone" });
    writeFileSync(desk.logOf(run.id), `${evil("output")}\n\x1b[31mred\x1b[0m &amp; </pre></dialog>\n`);

    await enter();
    await sees("the page", `document.getElementById("statement")?.textContent === "1 running, 1 waiting"`);
    expect(await look("location.href")).toBe(`http://127.0.0.1:${desk.port}/`);

    const row = await text("#running > li");
    for (const where of ["name", "project", "folder", "requester"]) expect(row).toContain(evil(where));
    expect(await text("#waiting > li")).toContain(evil("waiting"));

    // By the keyboard.
    await look(`document.querySelector("#running .name").focus()`);
    await pressEnter();
    await sees("the output", `document.querySelector("#output pre").textContent.includes("red")`);
    expect(await text("#output pre")).toBe(`${evil("output")}\nred &amp; </pre></dialog>\n`);
    expect(await text("#output dl")).toContain(evil("command"));

    await click("#output header .danger");
    expect(await isOpen("confirm")).toBe(true);
    expect(await text("#confirm-title")).toBe(`Stop “${evil("name")}”?`);
    // Enter on what has the focus stops nothing.
    await pressEnter();
    await sees("the question to go", `!document.getElementById("confirm").open`);
    expect(run.heard.map(({ type }) => type)).toEqual(["granted"]);
    await click("#output header .danger");
    await click("#confirm .sure");
    await until("the order", () => run.heard.at(-1)!.type === "stop");
    desk.clock.ahead += 3_000;
    run.end();
    await sees("the end", `document.querySelector("#output .state").dataset.state === "passed"`);
    await sees("the next one", `document.querySelectorAll("#running > li").length === 1`);

    // Nothing became an element, and nothing ran.
    expect(await look(`[window.ran ?? null, document.querySelectorAll("main img, main script, dialog img, dialog script").length].join()`)).toBe(",0");
    // Even code that got in could make no script of a text, in browsers that know this rule.
    expect(await look(`(() => { if (!window.trustedTypes) return "refused"; try { document.body.innerHTML = "<b>x</b>"; return document.querySelectorAll("b").length; } catch { return "refused"; } })()`)).toBe("refused");

    // The same names in the history, with one that took less time.
    const quick = desk.run("quick", { project: "a game", requester: "sam" });
    desk.clock.ahead += 1_000;
    waits.end();
    desk.clock.ahead += 1_000;
    quick.end();
    await view.navigate(`http://127.0.0.1:${desk.port}/history`);
    const names = () => look(`[...document.querySelectorAll("#sorts tbody a")].map((each) => each.textContent).join("|")`);
    await sees("the history", `document.querySelectorAll("#sorts tbody a").length === 3`);
    await click(`#sorts [data-order="name"]`);
    expect([await names(), await look("location.search")]).toEqual([[evil("name"), evil("waiting"), "quick"].sort().join("|"), "?order=name&up="]);
    expect(await text("#project")).toContain(evil("project"));
    // A sort by its link, a filter, and back.
    await look(`[...document.querySelectorAll("#sorts tbody a")].find((each) => each.textContent.includes("name")).click()`);
    await sees("one sort", `document.querySelectorAll("#last tbody tr").length === 1 && !document.getElementById("one").hidden`);
    expect(await text("#statement")).toBe(evil("name"));
    expect(await text("#last")).toContain(evil("requester"));
    await click("#last .name");
    await sees("its output", `document.querySelector("#output pre").textContent.includes("red")`);
    expect(await look<boolean>(`document.querySelector("#output .danger").hidden`)).toBe(true);
    await look(`history.back()`);
    await sees("all sorts again", `!document.getElementById("all").hidden`);
    await look(`(() => { const by = document.getElementById("requester"); by.value = "sam"; by.dispatchEvent(new Event("change")); })()`);
    await sees("those of one", `document.querySelectorAll("#sorts tbody a").length === 1`);
    expect([await names(), await look("new URLSearchParams(location.search).get('by')")]).toEqual(["quick", "sam"]);
    expect(await look(`[window.ran ?? null, document.querySelectorAll("main img, main script, dialog img, dialog script").length].join()`)).toBe(",0");
    expect(waits.heard.map(({ type }) => type)).not.toContain("stop");
  },
  60_000,
);

// Beside the first, as it mostly waits.
test.concurrent.if(other !== null)(
  "in a browser: old numbers are never shown as new, whether the service is silent or gone",
  async () => {
    await using desk = await openDesk();
    const { look, sees, text, enter } = eyesOf(other!, desk);
    desk.run("test");
    await enter();
    await sees("the page", `document.getElementById("statement")?.textContent === "1 running"`);

    // The connection is there, but nothing comes.
    const shows = (state: string) => sees(state, `document.getElementById("link").dataset.state === "${state}"`);
    const { tellAll } = desk.pages;
    desk.pages.tellAll = () => {};
    // Of the 4 s that the page waits, its clock takes most at once.
    await look(`(() => { const { now } = Date; Date.now = () => now() + 3_500; })()`);
    await shows("lost");
    expect(await text("#statement")).toBe("No connection");
    expect(await text("#notices")).toMatch(/Below is how it was at \d/);
    expect(await look(`[document.getElementById("main").inert, document.getElementById("pause").disabled].join()`)).toBe("true,true");
    desk.pages.tellAll = tellAll;
    await shows("live");
    // Nor with a service that doesn't know it.
    await look(`localStorage.setItem("kirokiu-key", "of another service")`);
    await desk.close();
    await shows("lost");
  },
  60_000,
);
