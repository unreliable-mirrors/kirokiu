// The door of the dashboard: which browser may see it, and what it gets.
//
// The token of `service.json` opens everything, so no browser ever gets it. This is what happens instead:
// - `kirokiu open` has the token, and asks for a ticket. It is good for one browser, once, for two minutes.
// - The browser comes with the ticket and gets two things made from the token: a cookie, and a key that the page keeps.
// - Files need the cookie, and the connection of the page needs both. Everything that a page shows comes over that
//   connection, what goes on and the history alike. The files are the same for everybody.
//
// Two, because neither is enough. Browsers send a cookie for 127.0.0.1 to every port of it, so any other program there
// that the person opens sees it. And what a page keeps could be read by a script that got into it, while no script
// sees this cookie. Neither of them opens anything that commands use, and both end with the service.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { PageFile } from "./page-files.ts";
import type { Moment } from "./page-protocol.ts";
import { PageSocket, type Live, type Wire } from "./page-socket.ts";

const ticketMs = 2 * 60 * 1000;
/** More than a person has open. Each one costs a little. */
const mostPages = 20;

/** Each page by its path, and the file that it is. */
const views: Record<string, string> = { "/": "/page/now.html", "/history": "/page/history.html" };

export interface PagesWorld extends Live {
  port: number;
  token: string;
  files: Map<string, PageFile>;
}

const digest = (text: string) => createHash("sha256").update(text).digest();
/** Takes the same time wherever the first difference is. */
const isSame = (one: string, other: string) => timingSafeEqual(digest(one), digest(other));

/** In the two colours of page.css, which only a browser that was let in can have. So is the typeface, and the system's stands in. */
const styleOfNote =
  ":root{color-scheme:light dark;--purple:#2e002a;--mint:#01f1ab;background:light-dark(var(--mint),var(--purple));color:light-dark(var(--purple),var(--mint))}" +
  "@supports (color:color(display-p3 0 0 0)){@media (color-gamut:p3){:root{--purple:color(display-p3 0.165740309 0.0029354842 0.1630338669);--mint:color(display-p3 0.2777829368 0.9532252399 0.665967883)}}}" +
  "body{font:1rem/1.6 ui-monospace,\"SF Mono\",Menlo,Consolas,\"DejaVu Sans Mono\",monospace;max-width:38rem;margin:20vh auto;padding:0 1.5rem}code{font:inherit;font-weight:600}";
const hashOfNote = `'sha256-${createHash("sha256").update(styleOfNote).digest("base64")}'`;

export class Pages {
  readonly #world: PagesWorld;
  readonly #tickets = new Map<string, { until: number; isUsed: boolean }>();
  readonly #sockets = new Set<PageSocket>();
  readonly #cookieName: string;
  readonly #cookie: string;
  readonly #key: string;
  #timer: ReturnType<typeof setInterval> | null = null;
  #round = 0;

  constructor(world: PagesWorld) {
    this.#world = world;
    // Services on other ports share the cookies of this address.
    this.#cookieName = `kirokiu-${world.port}`;
    const made = (what: string) => createHmac("sha256", world.token).update(`dashboard ${what}`).digest("hex");
    this.#cookie = made("cookie");
    this.#key = made("key");
  }

  makeTicket(): string {
    for (const [ticket, { until }] of this.#tickets) if (this.#world.now() > until) this.#tickets.delete(ticket);
    const ticket = randomBytes(32).toString("hex");
    this.#tickets.set(ticket, { until: this.#world.now() + ticketMs, isUsed: false });
    return ticket;
  }

  isUsed(ticket: string): boolean {
    return this.#tickets.get(ticket)?.isUsed ?? false;
  }

  #use(ticket: string | null): boolean {
    const known = ticket === null ? undefined : this.#tickets.get(ticket);
    if (!known || known.isUsed || this.#world.now() > known.until) return false;
    return (known.isUsed = true);
  }

  /** Null if this isn't for a page. The host and the origin were looked at before. `upgrade` makes it a WebSocket. */
  answer(request: Request, upgrade: (page: PageSocket) => boolean): Response | undefined | null {
    const { pathname, searchParams } = new URL(request.url);
    const isView = Object.hasOwn(views, pathname);
    const file = this.#world.files.get(isView ? views[pathname]! : pathname);
    const isPage = isView || pathname === "/open";
    if (!file && !isPage && pathname !== "/live") return null;
    if (request.method !== "GET") return note(405, "Only GET.");
    if (isFromElsewhere(request, isPage)) return new Response("Not for other websites\n", { status: 403, headers: this.#headers() });

    if (pathname === "/open") {
      if (!this.#use(searchParams.get("ticket"))) return note(401, "This link was used before, or it is too old.");
      const page = this.#world.files.get("/page/enter.html")!;
      const cookie = `${this.#cookieName}=${this.#cookie}; HttpOnly; SameSite=Strict; Path=/`;
      return new Response(String(page.body).replace("{key}", this.#key), { headers: { ...this.#headers(page.type), "set-cookie": cookie } });
    }
    if (!this.#hasCookie(request)) {
      return note(401, "The dashboard shows what runs on this computer, and can stop it. So a browser has to be let in first.");
    }
    if (pathname !== "/live") return new Response(file!.body, { headers: this.#headers(file!.type) });

    // Every browser says where a WebSocket comes from.
    if (request.headers.get("origin") === null) return new Response("No origin\n", { status: 403 });
    if (this.#sockets.size >= mostPages) return new Response("Too many pages are open\n", { status: 503 });
    const page = new PageSocket(this.#world, (key) => isSame(key, this.#key));
    return upgrade(page) ? undefined : new Response("Only for a WebSocket\n", { status: 426 });
  }

  #hasCookie(request: Request): boolean {
    const begin = `${this.#cookieName}=`;
    const cookies = (request.headers.get("cookie") ?? "").split(";").map((each) => each.trim());
    return cookies.some((each) => each.startsWith(begin) && isSame(each.slice(begin.length), this.#cookie));
  }

  #headers(type = "text/plain; charset=utf-8"): Record<string, string> {
    // Older versions of Safari don't count a WebSocket as 'self'.
    const own = `'self' ws://127.0.0.1:${this.#world.port}`;
    const policy = `script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src ${own}`;
    return headers(type, `${policy}; require-trusted-types-for 'script'; trusted-types 'none'`);
  }

  opened(page: PageSocket, wire: Wire): void {
    this.#sockets.add(page);
    page.opened(wire);
    // Nothing is done for pages while there is none.
    this.#timer ??= setInterval(() => this.#tell(), 250);
  }

  closed(page: PageSocket): void {
    this.#sockets.delete(page);
    page.closed();
    if (this.#sockets.size > 0 || !this.#timer) return;
    clearInterval(this.#timer);
    this.#timer = null;
  }

  #tell(): void {
    for (const page of this.#sockets) this.#world.guard(() => page.tellOutput());
    if (this.#round++ % 4 === 0) this.#world.guard(() => this.tellAll());
  }

  /** What all of them show is worked out once. */
  tellAll(): void {
    const pages = [...this.#sockets].filter((page) => page.isIn);
    if (pages.length === 0) return;
    const { now, text } = this.#world.queue();
    for (const page of pages) page.tellQueue(now, text);
  }

  /** One more moment for the charts. */
  tellPast(moment: Moment): void {
    for (const page of this.#sockets) if (page.isIn) page.tellPast(moment);
  }
}

/**
 * Browsers say by themselves whether another website is behind a request, also where they send no origin. Another port
 * of this computer is another origin too, and its pages get the cookie along. To follow a link to a page is fine, as
 * whoever made the link sees nothing of it.
 */
function isFromElsewhere(request: Request, isPage: boolean): boolean {
  const from = request.headers.get("sec-fetch-site");
  if (from === null || from === "same-origin" || from === "none") return false;
  return !(isPage && request.headers.get("sec-fetch-mode") === "navigate" && request.headers.get("sec-fetch-dest") === "document");
}

function headers(type: string, policy: string): Record<string, string> {
  return {
    "content-type": type,
    "content-security-policy": `default-src 'none'; ${policy}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
    "cross-origin-opener-policy": "same-origin",
    "cache-control": "no-store",
  };
}

/** For somebody who isn't let in. `why` is ours, and never holds anything of the request. */
function note(status: number, why: string): Response {
  const body = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>kirokiu</title>
<style>${styleOfNote}</style>
<p>${why}</p><p>In a terminal: <code>kirokiu open</code></p></html>
`;
  return new Response(body, { status, headers: headers("text/html; charset=utf-8", `style-src ${hashOfNote}`) });
}
