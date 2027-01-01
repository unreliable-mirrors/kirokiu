// What the system itself says about who keeps it awake.

const onWindows = process.platform === "win32";
const [command, ...words] = {
  // Only for administrators, as on CI.
  win32: ["powercfg", "/requests"],
  darwin: ["pmset", "-g", "assertions"],
}[process.platform as string] ?? [
  // `systemd-inhibit --list` cuts long lines.
  ...["busctl", "--system", "call", "org.freedesktop.login1", "/org/freedesktop/login1"],
  ...["org.freedesktop.login1.Manager", "ListInhibitors"],
];

async function ask(): Promise<string | null> {
  try {
    const child = Bun.spawn([command!, ...words], { stdout: "pipe", stderr: "ignore", stdin: "ignore", windowsHide: true });
    const text = await new Response(child.stdout).text();
    return (await child.exited) === 0 ? text : null;
  } catch {
    return null;
  }
}

/** False where nobody tells, as on Windows without administrator rights, or on a Linux without logind. */
export const canSee = (await ask()) !== null;
if (!canSee) console.warn(`Not tested here: whether the computer stays awake, as ${onWindows ? "only an administrator" : "nobody"} can see that`);

/** Whether the service with this process id keeps the computer awake. */
export async function keepsAwake(service: number): Promise<boolean> {
  const text = await ask();
  if (text === null) throw new Error("The system doesn't say who keeps it awake");
  return text.includes(`kirokiu: something runs (service ${service})`);
}
