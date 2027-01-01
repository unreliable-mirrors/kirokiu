// The service's network: who may talk to it, and what reaches `Turns`.

import { createHash, timingSafeEqual } from "node:crypto";
import type { Server, ServerWebSocket } from "bun";
import type { RunId } from "../scheduler/types.ts";
import { explain, type Log } from "./log.ts";
import {
  closeCodes,
  maxMessageBytes,
  paths,
  readHello,
  readRunnerMessage,
  type Hello,
  type QueueView,
  type RunAnswer,
  type RunnerMessage,
  type ServiceMessage,
  type ServiceStatus,
  type TicketAnswer,
  type TicketUse,
  type Welcome,
} from "./protocol.ts";
import type { PageSocket } from "./page-socket.ts";
import type { Pages } from "./pages.ts";
import type { Runner, Turns } from "./turns.ts";

/** The only address: nothing outside this computer can reach it. */
export const address = "127.0.0.1";

/** What the server needs of the service. */
export interface Desk {
  port: number;
  token: string;
  turns: Turns;
  pages: Pages;
  log: Log;
  status(): ServiceStatus;
  welcome(hello: Hello): Welcome;
  /** The service ends, soon after the answer is out. */
  end(why: string): void;
}

interface Connection {
  runner: Runner | null;
  run: RunId | null;
  /** It is one of the dashboard, and not of a runner. */
  page: PageSocket | null;
}

export interface OpenServer {
  /** Tells every runner that the service ends, and frees the port. */
  close(): Promise<void>;
}

/** Throws an error with the code `EADDRINUSE` if somebody else has the port. */
export function openServer(desk: Desk): OpenServer {
  const sockets = new Set<ServerWebSocket<Connection>>();
  const server = Bun.serve<Connection>({
    hostname: address,
    port: desk.port,
    maxRequestBodySize: maxMessageBytes,
    development: false,
    fetch: (request, server) => answer(desk, request, server),
    error(error) {
      desk.log(`A request failed: ${explain(error)}`);
      return new Response("The service failed. See service.log\n", { status: 500 });
    },
    websocket: {
      maxPayloadLength: maxMessageBytes,
      open(socket) {
        sockets.add(socket);
        if (socket.data.page) desk.pages.opened(socket.data.page, socket);
      },
      message: (socket, text) => receive(desk, socket, text),
      close(socket) {
        sockets.delete(socket);
        const { runner, run, page } = socket.data;
        if (page) desk.pages.closed(page);
        if (!runner || run === null) return;
        guard(desk.log, () => desk.turns.disconnected(runner, run));
        // A process that ends closes its connections a little before it is gone.
        setTimeout(() => guard(desk.log, () => desk.turns.check()), 250);
      },
    },
  });
  return {
    async close() {
      // The last answer and the reason get some time to go out.
      for (const socket of sockets) socket.close(closeCodes.ending, "The service ends");
      await Bun.sleep(50);
      await server.stop(true);
    },
  };
}

/** Why nobody there is answered, or null. This comes before the token, so that a website learns nothing about it. */
function wrongPlace(desk: Desk, request: Request): Response | null {
  const host = `${address}:${desk.port}`;
  // A website whose name was made to lead to this computer still sends its own name.
  if (request.headers.get("host") !== host) return new Response("Wrong host\n", { status: 403 });
  // Commands send no origin. Browsers do when another website is behind it.
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== `http://${host}`) return new Response("Wrong origin\n", { status: 403 });
  return null;
}

/** Takes the same time wherever the first difference is. */
function isToken(authorization: string | null, token: string): boolean {
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(authorization ?? ""), digest(`Bearer ${token}`));
}

async function answer(desk: Desk, request: Request, server: Server<Connection>): Promise<Response | undefined> {
  const refused = wrongPlace(desk, request);
  if (refused) return refused;
  const upgrade = (page: PageSocket | null) => server.upgrade(request, { data: { runner: null, run: null, page } });
  const forPage = desk.pages.answer(request, upgrade);
  if (forPage !== null) return forPage;
  if (!isToken(request.headers.get("authorization"), desk.token)) return new Response("Wrong token\n", { status: 401 });

  const { pathname, searchParams } = new URL(request.url);
  switch (`${request.method} ${pathname}`) {
    case `GET ${paths.status}`:
      return Response.json(desk.status());
    case `GET ${paths.queue}`:
      return Response.json(desk.turns.view() satisfies QueueView);
    case `GET ${paths.run}`: {
      const id = Number(searchParams.get("id"));
      if (!Number.isSafeInteger(id) || id <= 0) return new Response("Not the number of a run\n", { status: 400 });
      return Response.json({ run: desk.turns.one(id) } satisfies RunAnswer);
    }
    case `POST ${paths.hello}`: {
      const hello = readHello(await request.text());
      if (!hello) return new Response("Not a hello\n", { status: 400 });
      const welcome = desk.welcome(hello);
      if (welcome.answer === "restarting") desk.end("there is a newer version");
      return Response.json(welcome);
    }
    case `POST ${paths.ticket}`:
      return Response.json({ ticket: desk.pages.makeTicket() } satisfies TicketAnswer);
    case `GET ${paths.ticket}`:
      return Response.json({ isUsed: desk.pages.isUsed(searchParams.get("ticket") ?? "") } satisfies TicketUse);
    case `POST ${paths.stop}`:
      desk.end("somebody stopped it");
      return Response.json({});
    case `GET ${paths.runner}`:
      if (upgrade(null)) return undefined;
      return new Response("Only for a WebSocket\n", { status: 426 });
    default:
      return new Response("There is nothing here\n", { status: 404 });
  }
}

function receive(desk: Desk, socket: ServerWebSocket<Connection>, text: string | Buffer): void {
  const { page } = socket.data;
  if (page) {
    let isUnderstood = false;
    guard(desk.log, () => (isUnderstood = typeof text === "string" && page.hear(text)));
    if (!isUnderstood) socket.close(closeCodes.badMessage, "Not understood");
    return;
  }
  const message = typeof text === "string" ? readRunnerMessage(text) : null;
  if (message === "unknown") return;
  if (!message || (message.type !== "ask" && socket.data.run === null)) {
    socket.close(closeCodes.badMessage, "Not understood");
    return;
  }
  // The runner connects again and says everything once more.
  if (!guard(desk.log, () => handle(desk.turns, socket, message))) {
    socket.close(closeCodes.failed, "The service failed");
  }
}

function handle(turns: Turns, socket: ServerWebSocket<Connection>, message: RunnerMessage): void {
  const { data } = socket;
  if (message.type === "ask") {
    data.runner ??= { send: (answer: ServiceMessage) => void socket.send(JSON.stringify(answer)) };
    data.run = turns.ask(data.runner, message);
  } else if (message.type === "use") {
    turns.use(data.run!, message);
  } else {
    turns.end(data.runner!, data.run!, message);
  }
}

/** One thing that fails must not end the service for everybody. */
export function guard(log: Log, act: () => void): boolean {
  try {
    act();
    return true;
  } catch (error) {
    log(`Something failed: ${explain(error)}`);
    return false;
  }
}
