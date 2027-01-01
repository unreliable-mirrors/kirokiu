import type { Tree } from "./tree.ts";
import { TreeOnPosix, type Mark } from "./tree-posix.ts";
import { TreeOnWindows } from "./tree-windows.ts";

/** Of this system. Without a `mark`, what left the group of the command is left to somebody else. */
export const makeTree = (mark: Mark | null): Tree =>
  process.platform === "win32" ? new TreeOnWindows() : new TreeOnPosix(mark);
