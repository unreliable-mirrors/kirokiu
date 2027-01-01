import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

/**
 * Makes the folder if it isn't there, so that only the user can read what is in it.
 *
 * On Windows a user's own folder is already closed to everybody but the user, the administrators and the system,
 * and what is made inside gets the same. So only a folder somewhere else needs more.
 */
export function makePrivateFolder(folder: string): void {
  const isNew = !existsSync(folder);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(folder, 0o700);
  else if (isNew && !isInside(folder, homedir())) closeOnWindows(folder);
}

function isInside(folder: string, parent: string): boolean {
  const path = relative(parent, folder);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

/** Takes away what the folder got from its parent, and gives it to the user alone. */
export function closeOnWindows(folder: string): void {
  // By full path: another program with this name may come first in PATH.
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  // By number, as the name of the user can be the name of the computer too.
  const user = call(join(system, "whoami.exe"), "/user", "/fo", "csv", "/nh").match(/S-1-[\d-]+/)?.[0];
  if (!user) throw new Error(`Can't find out whose the folder ${folder} should be`);
  // Rights that were given to the folder itself go first, and then those that come from its parent.
  call(join(system, "icacls.exe"), folder, "/reset");
  call(join(system, "icacls.exe"), folder, "/inheritance:r", "/grant:r", `*${user}:(OI)(CI)F`);
}

function call(...command: string[]): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command, { windowsHide: true });
  if (exitCode !== 0) throw new Error(`${command[0]} failed: ${stderr}${stdout}`);
  return stdout.toString();
}
