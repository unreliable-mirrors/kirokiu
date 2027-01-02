// What the tests let `kirokiu run` start: `bun child.ts <what> [...]`. Those that stay write down who they are in the
// home folder, and never live longer than 40 s.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { getPriority } from "node:os";
import { join } from "node:path";
import { startDetached } from "../../src/platform/detached.ts";
import { lives, startOf, thisProcess } from "../../src/platform/process.ts";
import { childrenFolder } from "./children.ts";

const [what, ...words] = process.argv.slice(2);

function register(name: string, who = thisProcess()): void {
  // The home comes as an argument where the environment is empty.
  const folder = childrenFolder(process.env.KIROKIU_HOME ?? words[1]!);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  writeFileSync(`${path}.draft`, JSON.stringify(who));
  renameSync(`${path}.draft`, path);
}

function stay(): Promise<void> {
  // As stubborn as it gets.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => {});
  return Bun.sleep(40_000);
}

const start = (name: string, options: object = {}) =>
  Bun.spawn([process.execPath, import.meta.path, "stay", name, process.env.KIROKIU_HOME!], {
    stdio: ["ignore", "inherit", "inherit"],
    ...options,
  });

function writeAll(file: number, bytes: Uint8Array): void {
  for (let done = 0; done < bytes.length; ) done += writeSync(file, bytes, done);
}

switch (what) {
  case "stay":
    register(words[0]!);
    await stay();
    break;

  // `tree [end]`: one child, and one in a session of its own. With `end` it ends before them.
  case "tree":
    start("child");
    start("apart", { detached: true });
    if (words[0] === "end") {
      await Bun.sleep(1_000);
      process.exit(5);
    }
    register("command");
    await stay();
    break;

  // Leaves one behind that nothing leads to, and that keeps the output open.
  case "escape":
    start("escaped", { detached: true, env: {} }).unref();
    await Bun.sleep(700);
    process.exit(0);

  // Which of the others live.
  case "look": {
    const folder = childrenFolder(process.env.KIROKIU_HOME!);
    const all = readdirSync(folder).map((name) => [name, lives(JSON.parse(readFileSync(join(folder, name), "utf8")))]);
    writeAll(1, Buffer.from(JSON.stringify(Object.fromEntries(all))));
    break;
  }

  case "show":
    writeAll(1, Buffer.from(JSON.stringify({ args: words, folder: process.cwd(), env: process.env, input: await Bun.stdin.text() })));
    break;

  // `priority [exit code]`
  case "priority":
    writeAll(1, Buffer.from(String(getPriority())));
    process.exit(Number(words[0] ?? 0));

  // Starts the service of a test, as a command does that finds none.
  case "service": {
    const home = process.env.KIROKIU_HOME!;
    await startDetached({ script: join(import.meta.dir, "../service/fast.ts"), args: [home], folder: home });
    break;
  }

  // All bytes, which aren't UTF-8, and no end of line. Something else goes to the other output.
  case "bytes":
    writeAll(1, Uint8Array.from({ length: 256 }, (_, i) => i));
    writeAll(2, Uint8Array.from([0xff, 0xfe, 0x00, 0x0a, 0x0d]));
    break;

  // `much <MiB>`: writes down how many it got rid of.
  case "much": {
    const piece = Buffer.from(Array.from({ length: 1024 * 1024 }, (_, i) => (i * 7 + (i >> 8)) & 255));
    for (let i = 1; i <= Number(words[0]); i++) {
      piece[0] = i & 255;
      writeAll(1, piece);
      writeFileSync(join(process.env.KIROKIU_HOME!, "written"), String(i));
    }
    break;
  }

  // `lines <n>`: so many, then silence until `go` is there, then one more without an end.
  case "lines": {
    for (let i = 1; i <= Number(words[0]); i++) writeAll(1, Buffer.from(`line ${i}\n`));
    register("lines");
    setTimeout(() => process.exit(1), 40_000).unref();
    while (!existsSync(join(process.env.KIROKIU_HOME!, "go"))) await Bun.sleep(50);
    writeAll(1, Buffer.from("the end"));
    process.exit(9);
  }

  // `outer <command...>`: starts it with its own input, and stays.
  case "outer": {
    const { pid } = Bun.spawn(words, { stdio: ["inherit", "inherit", "inherit"] });
    register("inner", { pid, started: startOf(pid)! });
    await stay();
    break;
  }

  // `caller <how> <command...>`: calls kirokiu as a script does, starts something else, and stays. `pipe`: its input is
  // ours alone. `pass`: it is the one of this process, so somebody else has the other end. With `-detached` what it
  // calls outlives it on Windows too, where Bun's children otherwise end with it.
  case "caller": {
    const [how, ...command] = words;
    const input = how!.startsWith("pass") ? "inherit" : "pipe";
    const called = Bun.spawn(command, { stdio: [input, "inherit", "inherit"], detached: how!.endsWith("-detached") });
    start("work", { stdio: ["ignore", "ignore", "ignore"], detached: true });
    register("caller");
    await called.exited;
    await stay();
    break;
  }

  // Reads nothing until it is told to, and then counts.
  case "sip": {
    register("sip");
    setTimeout(() => process.exit(1), 40_000).unref();
    while (!existsSync(join(process.env.KIROKIU_HOME!, "go"))) await Bun.sleep(50);
    let bytes = 0;
    for await (const chunk of Bun.stdin.stream()) bytes += chunk.length;
    writeAll(1, Buffer.from(String(bytes)));
    break;
  }

  default:
    throw new Error(`What is ${what}?`);
}
