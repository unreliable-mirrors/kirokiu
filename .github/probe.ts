// Only for the measurement of one issue. It is taken out again.
import { availableParallelism } from "node:os";
const n = availableParallelism();
const [role, arg] = process.argv.slice(2);
if (role === "burn") {
  const t = performance.now(), c = process.cpuUsage(); let s = 0;
  while (performance.now() - t < Number(arg)) for (let i = 0; i < 1e5; i++) s = (s + i) | 0;
  const d = process.cpuUsage(c); console.log((d.user + d.system) / 1000 / (performance.now() - t)); process.exit(0);
}
const perl = (ms: number) => ["perl", "-MTime::HiRes=time", "-e", `$t=time; while(time-$t<${ms / 1000}){$x++ for 1..10000} ($u,$s)=times; printf "%.3f\n", ($u+$s)/(time-$t)`];
const bun = (ms: number) => [process.execPath, import.meta.path, "burn", String(ms)];
const quote = (w: string[]) => w.map((x) => `'${x}'`).join(" ");
const mac = process.platform === "darwin";
const launchers: Record<string, string[]> = {
  "plain": [], "nice 5": ["nice", "-n", "5"], "nice 10": ["nice", "-n", "10"], "nice 19": ["nice", "-n", "19"],
  ...(mac && { "clamp utility": ["taskpolicy", "-c", "utility"], "clamp utility, nice 10": ["nice", "-n", "10", "taskpolicy", "-c", "utility"], "background": ["taskpolicy", "-b"] }),
};
const sh = (c: string) => Bun.spawnSync(["sh", "-c", c]).stdout.toString();
console.log(n, "processors; own nice", require("os").getPriority(0)); console.log(sh("uptime; ps -Ao pcpu,pri,nice,comm -r | head -8"));
for (let round = 0; round < 2; round++) for (const [bn, burner] of [["bun", bun], ["perl", perl]] as const) for (const [name, words] of Object.entries(launchers)) {
  const all = Array.from({ length: n }, () => `${quote(burner(4500))} >/dev/null &`).join(" ");
  const run = Bun.spawn([...words, "sh", "-c", `${all} wait`], { detached: true, stdio: ["ignore", "ignore", "inherit"] });
  await Bun.sleep(700);
  const o = [bun(2500), perl(2500)].map((w) => Bun.spawn(w, { stdout: "pipe", detached: true }));
  if (round === 0) { await Bun.sleep(1200); console.log(sh(`ps -Ao pid,pgid,pri,nice,pcpu,comm | awk '$2==${run.pid} || $1==${o[0]!.pid} || $1==${o[1]!.pid}'`)); if (mac) console.log(sh(`ps -M -p ${o[0]!.pid} | head -4`)); }
  const r = await Promise.all(o.map((p) => new Response(p.stdout).text()));
  console.log(`RESULT run=${bn} ${name}: bun ${Number(r[0]).toFixed(2)} perl ${Number(r[1]).toFixed(2)}`);
  try { process.kill(-run.pid, "SIGKILL"); } catch {}
  await run.exited; await Bun.sleep(200);
}
