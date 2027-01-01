// A browser without a screen: it comes with a ticket, keeps what it gets, and talks as the page does.

import { request } from "node:http";
import type { FromPage, Order, ToPage } from "../../src/service/page-protocol.ts";
import { until } from "../service/world.ts";

export interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** Exactly these headers, which `fetch` wouldn't allow. */
export function ask(port: number, path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const asked = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (response) => {
      let body = "";
      response.on("data", (part) => (body += part));
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    });
    asked.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode!, headers: response.headers, body: "" });
    });
    asked.on("error", reject);
    asked.end();
  });
}

export interface Pass {
  cookie: string;
  key: string;
}

export async function enter(port: number, ticket: string): Promise<Pass & { answer: Answer }> {
  const answer = await ask(port, `/open?ticket=${ticket}`);
  const cookie = String(answer.headers["set-cookie"] ?? "").split(";")[0]!;
  return { answer, cookie, key: answer.body.match(/name="kirokiu-key" content="([^"]*)"/)?.[1] ?? "" };
}

export class Visitor {
  readonly heard: ToPage[] = [];
  closed = 0;
  readonly #socket: WebSocket;
  #orders = 0;

  constructor(port: number, { cookie, key }: Pass) {
    this.#socket = new WebSocket(`ws://127.0.0.1:${port}/live`, { headers: { cookie, origin: `http://127.0.0.1:${port}` } });
    this.#socket.onopen = () => this.say({ type: "key", key });
    this.#socket.onmessage = ({ data }) => void this.heard.push(JSON.parse(String(data)) as ToPage);
    this.#socket.onclose = ({ code }) => (this.closed = code);
  }

  say(message: FromPage | object): void {
    this.#socket.send(JSON.stringify(message));
  }

  hears<Type extends ToPage["type"]>(type: Type, which: (message: Extract<ToPage, { type: Type }>) => boolean = () => true) {
    return until(`${type}, after ${JSON.stringify(this.heard).slice(0, 2_000)}`, () =>
      (this.heard as Extract<ToPage, { type: Type }>[]).find((message) => message.type === type && which(message)),
    );
  }

  /** As it was told last. */
  get queue() {
    return this.heard.findLast((message) => message.type === "queue")!.queue;
  }

  /** Returns what is wrong, or null. */
  async order(what: Order): Promise<string | null> {
    const order = ++this.#orders;
    this.say({ type: "order", order, what });
    return (await this.hears("done", (message) => message.order === order)).trouble;
  }

  /** All output that came so far. */
  get output(): string {
    return this.heard.map((message) => (message.type === "output" ? message.text : "")).join("");
  }

  close(): void {
    this.#socket.close();
  }
}
