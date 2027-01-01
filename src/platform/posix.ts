// The calls to macOS and Linux that Bun has no function for. Opened only when one is needed.

import { dlopen, ptr } from "bun:ffi";

const onMac = process.platform === "darwin";
const closeOnExec = 0o2000000;

function open() {
  const shared = { sigaction: { args: ["i32", "ptr", "ptr"], returns: "i32" } } as const;
  if (onMac) {
    const { symbols } = dlopen("libSystem.B.dylib", { ...shared, pipe: { args: ["ptr"], returns: "i32" } });
    return { sigaction: symbols.sigaction, pipe: (ends: Int32Array) => symbols.pipe(ptr(ends)) };
  }
  const { symbols } = openFirst(["libc.so.6", "libc.so", `libc.musl-${process.arch === "arm64" ? "aarch64" : "x86_64"}.so.1`], (name) =>
    dlopen(name, { ...shared, pipe2: { args: ["ptr", "i32"], returns: "i32" } }),
  );
  return { sigaction: symbols.sigaction, pipe: (ends: Int32Array) => symbols.pipe2(ptr(ends), closeOnExec) };
}

let opened: ReturnType<typeof open> | undefined;
const libc = () => (opened ??= open());

function openFirst<T>(names: string[], attempt: (name: string) => T): T {
  const [name, ...others] = names;
  try {
    return attempt(name!);
  } catch (error) {
    if (others.length === 0) throw error;
    return openFirst(others, attempt);
  }
}

/** A pipe of our own. Those of `Bun.spawn` are sockets, which a program can't open again as /dev/stdout. */
export function makePipe(): { readEnd: number; writeEnd: number } {
  const ends = new Int32Array(2);
  if (libc().pipe(ends) !== 0) throw new Error("No pipe could be made");
  return { readEnd: ends[0]!, writeEnd: ends[1]! };
}

/** Whether this process was started with the signal switched off, as `nohup` does, and `&` in a script. */
export function isIgnored(signal: number): boolean {
  const ignored = 1n;
  const action = new BigUint64Array(32);
  return libc().sigaction(signal, null, ptr(action)) === 0 && action[0] === ignored;
}
