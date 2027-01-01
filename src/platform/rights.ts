// Who may do what with a file on Windows. There a new file gets the rights of its folder, and a rename doesn't bring
// along those that the user gave to the one before.

import { dlopen, ptr } from "bun:ffi";

const open = () =>
  dlopen("advapi32.dll", {
    GetFileSecurityW: { args: ["ptr", "u32", "ptr", "u32", "ptr"], returns: "i32" },
    SetFileSecurityW: { args: ["ptr", "u32", "ptr"], returns: "i32" },
  }).symbols;
let opened: ReturnType<typeof open> | undefined;

const accessList = 4;
const wide = (path: string) => Buffer.from(`${path}\0`, "utf16le");

/** The security descriptor with the list of who may do what. */
function readRights(path: string): Uint8Array {
  opened ??= open();
  const name = wide(path);
  const length = new Uint32Array(1);
  // No list is longer than 64 KB, and a little is around it.
  const rights = new Uint8Array(70_000);
  if (!opened.GetFileSecurityW(ptr(name), accessList, ptr(rights), rights.length, ptr(length))) {
    throw new Error(`Windows doesn't say who may use ${path}`);
  }
  return rights.slice(0, length[0]);
}

export function copyRights(from: string, to: string): void {
  const rights = readRights(from);
  const name = wide(to);
  if (!opened!.SetFileSecurityW(ptr(name), accessList, ptr(rights))) {
    throw new Error(`The rights of ${from} can't be given to another file`);
  }
}

/** Whether everybody, or everybody with an account, may read it. */
export function isOpenToOthers(path: string): boolean {
  const rights = readRights(path);
  const view = new DataView(rights.buffer, rights.byteOffset, rights.byteLength);
  const list = view.getUint32(16, true);
  // Without a list everybody may do everything.
  if (list === 0) return true;
  const count = view.getUint16(list + 4, true);
  let at = list + 8;
  for (let i = 0; i < count; i++) {
    const [allows, readData] = [0, 1];
    const generic = 0x80000000 | 0x10000000;
    const mask = view.getUint32(at + 4, true);
    if (view.getUint8(at) === allows && (mask & (readData | generic)) !== 0 && isEverybody(view, at + 8)) return true;
    at += view.getUint16(at + 2, true);
  }
  return false;
}

/** Everyone is S-1-1-0, those who have signed in S-1-5-11, and the group Users S-1-5-32-545. */
function isEverybody(view: DataView, at: number): boolean {
  const parts = Array.from({ length: view.getUint8(at + 1) }, (_, i) => view.getUint32(at + 8 + 4 * i, true));
  const name = [view.getUint8(at + 7), ...parts].join("-");
  return name === "1-0" || name === "5-11" || name === "5-32-545";
}
