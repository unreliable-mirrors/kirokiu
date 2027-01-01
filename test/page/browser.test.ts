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
const browser = startBrowser();
afterAll(() => browser?.close());

/** Does something if anything of it is ever taken for HTML. */
const evil = (where: string) => `<img src=x onerror="window.ran='${where}'"><script>window.ran='${where}'</script>`;

test.if(browser !== null)(
  "in a browser: HTML and scripts in output, name, project, folder, command and who asked are only text, stop asks first with the name, and old numbers are never shown as new",
  async () => {
    await using desk = await openDesk();
    const view = browser!;
    const look = <T = string>(code: string) => view.evaluate(code) as Promise<T>;
    const sees = (what: string, code: string) => until(`${what}, in ${desk.port}`, () => look<boolean>(code));
    const text = (selector: string) => look(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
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

    // By the link, which doesn't stay in the address.
    await view.navigate(`http://127.0.0.1:${desk.port}/open?ticket=${desk.pages.makeTicket()}`);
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

    // The connection is there, but nothing comes.
    const shows = (state: string) => sees(state, `document.getElementById("link").dataset.state === "${state}"`);
    const { tellAll } = desk.pages;
    desk.pages.tellAll = () => {};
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
    expect(waits.heard.at(-1)!.type).toBe("granted");
  },
  60_000,
);
