// Starts heavy work through kirokiu, the queue for all projects on a computer. Copy this file into a repo as it is, and
// call it from package.json: "test:slow": "bun scripts/heavy.ts test:slow -- bun test slow"
// Options of `kirokiu run`, such as --long, go in front of the name. It never needs to change with kirokiu.

const words = process.argv.slice(2);
const isCI = !["", "0", "false"].includes((process.env.CI ?? "").toLowerCase());
const [program = "", ...args] = isCI ? words.slice(words.indexOf("--") + 1) : ["kirokiu", "run", ...words];
if (!isCI && !Bun.which(program)) {
  console.error("This has to wait for its turn, but kirokiu isn't installed. Nothing was run. Install it, and try again:\n  bun install -g github:unreliable-mirrors/kirokiu\n  kirokiu setup");
  process.exit(127);
}
// Here this becomes kirokiu. Otherwise whoever ends this process by force would leave kirokiu and its command behind.
// Windows has no such thing, and there what Bun started ends with it.
if (!isCI && process.platform !== "win32") process.execve!(Bun.which(program)!, [program, ...args], process.env);
const child = Bun.spawn([program, ...args], { stdio: ["inherit", "inherit", "inherit"] });
// Windows tells the child by itself, and would end it by force here.
const pass = (signal: NodeJS.Signals) => process.platform === "win32" || child.kill(signal);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(signal, pass);
const code = await child.exited;
// Bun cuts it to 8 bits, and then 256 would say that all went well.
process.exit(code % 256 || Math.min(code, 1));

export {};
