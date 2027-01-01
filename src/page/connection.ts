// The page's connection to the service: it connects again by itself, and knows when what the page shows is old.

import type { FromPage, HistoryQuestion, Order, pageCloseCodes, ToPage } from "../service/page-protocol.ts";

/** Written out, as only the types of that file reach the browser. */
const wrongKey: typeof pageCloseCodes.wrongKey = 4101;
const keyName = "kirokiu-key";

export const keepKey = (key: string) => localStorage.setItem(keyName, key);

/**
 * - `live`: the service spoke a moment ago.
 * - `lost`: it doesn't answer.
 * - `locked`: it answers, and doesn't let this page in. It is another one than that which did.
 */
export type State = "connecting" | "live" | "lost" | "locked";

/** The service says something every second. */
const silentMs = 4_000;
const againMs = 1_500;

export class Connection {
  state: State = "connecting";
  /** When the service spoke last, by the clock of this computer. */
  heardAt = Date.now();

  readonly #onState: (state: State) => void;
  readonly #onMessage: (message: ToPage) => void;
  readonly #orders = new Map<number, (trouble: string | null) => void>();
  #socket: WebSocket | null = null;
  #lastOrder = 0;

  constructor(onState: (state: State) => void, onMessage: (message: ToPage) => void) {
    this.#onState = onState;
    this.#onMessage = onMessage;
    this.#connect();
    setInterval(() => this.check(), 500);
    // A computer that slept shows what was before it until something looks.
    document.addEventListener("visibilitychange", () => this.check());
  }

  check(): void {
    if (this.state === "live" && Math.abs(Date.now() - this.heardAt) > silentMs) this.#fail("lost");
  }

  #connect(): void {
    const socket = new WebSocket(`ws://${location.host}/live`);
    this.#socket = socket;
    // `kirokiu open` may have brought another one meanwhile, in another tab.
    socket.onopen = () => socket.send(JSON.stringify({ type: "key", key: localStorage.getItem(keyName) ?? "" } satisfies FromPage));
    socket.onmessage = ({ data }) => {
      if (socket !== this.#socket) return;
      this.heardAt = Date.now();
      const message = JSON.parse(data as string) as ToPage;
      if (message.type === "done") {
        this.#orders.get(message.order)?.(message.trouble);
        this.#orders.delete(message.order);
        return;
      }
      if (this.state !== "live") this.#become("live");
      this.#onMessage(message);
    };
    socket.onclose = ({ code }) => {
      if (socket !== this.#socket) return;
      if (code === wrongKey) this.#fail("locked");
      else void this.#whyNot().then((why) => socket === this.#socket && this.#fail(why));
    };
    // One that hangs before it is open.
    setTimeout(() => socket.readyState === WebSocket.CONNECTING && socket.close(), silentMs);
  }

  /** A browser doesn't tell a page why a WebSocket was refused. */
  async #whyNot(): Promise<"lost" | "locked"> {
    try {
      const { status } = await fetch("/", { signal: AbortSignal.timeout(silentMs) });
      return status === 401 ? "locked" : "lost";
    } catch {
      return "lost";
    }
  }

  #fail(state: "lost" | "locked"): void {
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
    for (const answer of this.#orders.values()) answer("The connection was lost. Look whether it was done.");
    this.#orders.clear();
    this.#become(state);
    setTimeout(() => this.#connect(), againMs);
  }

  #become(state: State): void {
    if (this.state === state) return;
    this.state = state;
    this.#onState(state);
  }

  /** Returns what is wrong, or null. */
  order(what: Order): Promise<string | null> {
    if (this.state !== "live") return Promise.resolve("There is no connection, so nothing was done.");
    const order = ++this.#lastOrder;
    this.#send({ type: "order", order, what });
    return new Promise((resolve) => this.#orders.set(order, resolve));
  }

  watch(run: number | null): void {
    if (this.state === "live") this.#send({ type: "watch", run });
  }

  /** The answer comes as a message, with the same number. */
  look(question: number, at: HistoryQuestion): void {
    if (this.state === "live") this.#send({ type: "look", question, at });
  }

  #send(message: FromPage): void {
    this.#socket?.send(JSON.stringify(message));
  }
}
