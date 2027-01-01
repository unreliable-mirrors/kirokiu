// Asks the system not to go to sleep by itself. The screen may go off, and a person who closes the lid or chooses to
// sleep still gets that. On each system the request ends with the process that made it, also after a forced kill.

import { dlopen, ptr } from "bun:ffi";
import { kernel32 } from "./windows.ts";

export interface Request {
  /** Fulfilled with the reason if the system didn't grant it after all, or it ended without `release`. */
  lost: Promise<string>;
  release(): void;
}

/** Throws if the system refuses at once. `why` is shown to a person who asks what keeps the computer awake. */
export function stayAwake(why: string): Request {
  if (process.platform === "win32") return { lost: never, release: onWindows(why) };
  return process.platform === "darwin" ? { lost: never, release: onMac(why) } : onLinux(why);
}

/** Asks, and takes it back at once. Returns why it doesn't work, or null. */
export function whyNotAwake(why: string): string | null {
  try {
    if (process.platform !== "linux") stayAwake(why).release();
    else {
      const { exitCode, stderr } = Bun.spawnSync([...inhibit(why), "true"], { stdin: "ignore", stdout: "ignore", timeout: 5_000 });
      if (exitCode !== 0) return reasonIn(stderr.toString());
    }
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const never = new Promise<string>(() => {});

/** `powercfg /requests` shows it, to an administrator. */
function onWindows(why: string): () => void {
  const { PowerCreateRequest, PowerSetRequest, CloseHandle } = kernel32();
  const systemRequired = 1;
  const text = Buffer.from(`${why}\0`, "utf16le");
  const reason = new DataView(new ArrayBuffer(32));
  const simpleString = 1;
  reason.setUint32(4, simpleString, true);
  reason.setBigUint64(8, BigInt(ptr(text)), true);
  const request = BigInt(PowerCreateRequest(ptr(reason)));
  if (request === -1n) throw new Error("Windows makes no power request");
  if (!PowerSetRequest(request, systemRequired)) {
    CloseHandle(request);
    throw new Error("Windows refused the power request");
  }
  return () => void CloseHandle(request);
}

// What it makes are numbers here, as some of its pointers use all 64 bits.
const openMac = () =>
  dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", {
    CFStringCreateWithCString: { args: ["ptr", "ptr", "u32"], returns: "i64" },
    CFRelease: { args: ["i64"], returns: "void" },
    IOPMAssertionCreateWithName: { args: ["i64", "u32", "i64", "ptr"], returns: "i32" },
    IOPMAssertionRelease: { args: ["u32"], returns: "i32" },
  }).symbols;
let mac: ReturnType<typeof openMac> | undefined;

/** `pmset -g assertions` shows it. */
function onMac(why: string): () => void {
  const symbols = (mac ??= openMac());
  const utf8 = 0x08000100;
  const on = 255;
  const [type, name] = ["PreventUserIdleSystemSleep", why].map((text) =>
    symbols.CFStringCreateWithCString(null, ptr(Buffer.from(`${text}\0`)), utf8),
  ) as [bigint, bigint];
  const id = new Uint32Array(1);
  const result = symbols.IOPMAssertionCreateWithName(type, on, name, ptr(id));
  symbols.CFRelease(type);
  symbols.CFRelease(name);
  if (result !== 0) throw new Error(`macOS refused the power assertion (${result})`);
  return () => void symbols.IOPMAssertionRelease(id[0]!);
}

/** Not `sleep` instead of `idle`: that would stop a person who chooses to sleep. `systemd-inhibit --list` shows it. */
const inhibit = (why: string) => ["systemd-inhibit", "--what=idle", "--mode=block", "--who=kirokiu", `--why=${why}`];

/**
 * logind grants it to whoever has a file open, which Bun can't be handed. So systemd's own program has it, for as long
 * as `cat` reads: until our end of its input closes, which the end of this process does too.
 */
function onLinux(why: string): Request {
  const child = Bun.spawn([...inhibit(why), "cat"], { stdin: "pipe", stdout: "ignore", stderr: "pipe" });
  child.unref();
  const said = new Response(child.stderr).text();
  return {
    lost: child.exited.then(async () => reasonIn(await said)),
    release: () => void child.stdin.end(),
  };
}

const reasonIn = (output: string) => output.trim().split("\n").at(-1) || "systemd-inhibit ended";
