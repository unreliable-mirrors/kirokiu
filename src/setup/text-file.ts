// Reading and replacing files that belong to the user. Whoever reads one sees the old text or the new one, never half
// of it, and what can't be replaced without losing something is left alone.

import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { KirokiuError } from "../errors.ts";
import { makePrivateFolder } from "../platform/private-folder.ts";
import { copyRights } from "../platform/rights.ts";

export interface TextFile {
  /** As the user knows it. */
  path: string;
  /** Where it really is, if `path` is a link. */
  real: string;
  isLink: boolean;
  /** Null if there is no such file. A byte order mark stays in it. */
  text: string | null;
}

/** Why a file is left alone. */
export class LeftAlone extends KirokiuError {}

export function readTextFile(path: string): TextFile {
  let real = path;
  let isLink = false;
  let text: string;
  try {
    isLink = fs.lstatSync(path).isSymbolicLink();
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { path, real, isLink, text: null };
    throw new LeftAlone(`${path} can't be looked at: ${(error as Error).message}`);
  }
  try {
    real = fs.realpathSync(path);
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(real));
  } catch (error) {
    if (isLink && codeOf(error) === "ENOENT") throw new LeftAlone(`${path} is a link to a file that isn't there`);
    if (error instanceof TypeError) throw new LeftAlone(`${path} isn't UTF-8 text`);
    throw new LeftAlone(`${path} can't be read: ${(error as Error).message}`);
  }
  if (text.includes("\0")) throw new LeftAlone(`${path} isn't UTF-8 text`);
  return { path, real, isLink, text };
}

/** Throws if the user has made it read-only. A rename would go over that on some systems. */
export function checkWritable({ path, real, text }: TextFile): void {
  if (text === null) return;
  try {
    fs.accessSync(real, fs.constants.W_OK);
  } catch {
    throw new LeftAlone(`${path} is read-only`);
  }
}

/** Throws if it isn't any more what was read before. */
function checkUnchanged(file: TextFile): void {
  const now = readTextFile(file.path);
  if (now.text !== file.text || now.real !== file.real) {
    throw new LeftAlone(`${file.path} was changed by somebody else just now. Start again`);
  }
}

export function replaceTextFile(file: TextFile, text: string): void {
  checkWritable(file);
  const draft = `${file.real}.kirokiu-${process.pid}`;
  try {
    if (file.text === null) fs.mkdirSync(dirname(file.real), { recursive: true });
    fs.writeFileSync(draft, text, { flush: true });
    if (file.text !== null) keepRights(file.real, draft);
    checkUnchanged(file);
    rename(draft, file.real);
  } catch (error) {
    fs.rmSync(draft, { force: true });
    if (error instanceof KirokiuError) throw error;
    throw new LeftAlone(`${file.path} can't be written: ${(error as Error).message}`);
  }
}

export function deleteTextFile(file: TextFile): void {
  checkUnchanged(file);
  fs.rmSync(file.real, { force: true });
}

/** Keeps a copy in kirokiu's own folder, which only the user can read: settings may hold secrets. Returns its path. */
export function backUp(file: TextFile, home: string): string | null {
  if (file.text === null) return null;
  const folder = join(home, "backups");
  makePrivateFolder(folder);
  const time = new Date().toLocaleString("sv").replace(/\D/g, "");
  for (let number = 1; ; number++) {
    const copy = join(folder, `${time}${number > 1 ? `-${number}` : ""}-${basename(file.path)}`);
    try {
      fs.copyFileSync(file.real, copy, fs.constants.COPYFILE_EXCL);
      return copy;
    } catch (error) {
      if (codeOf(error) === "EEXIST") continue;
      throw new LeftAlone(`${file.path} is left as it is, as no copy can be kept in ${folder}: ${(error as Error).message}`);
    }
  }
}

function keepRights(from: string, to: string): void {
  if (process.platform === "win32") return copyRights(from, to);
  const [old, draft] = [fs.statSync(from), fs.statSync(to)];
  if (old.uid !== draft.uid || old.gid !== draft.gid) fs.chownSync(to, old.uid, old.gid);
  fs.chmodSync(to, old.mode & 0o7777);
}

function rename(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      // Windows refuses it while somebody reads the old one.
      if (attempt === 50) throw error;
      Bun.sleepSync(20);
    }
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;
