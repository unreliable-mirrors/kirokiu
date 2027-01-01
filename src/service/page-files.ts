// The files of the dashboard. Nothing builds them when kirokiu is installed: the browser gets each one by itself, and
// the service only takes the types out of those in TypeScript.

import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

const source = join(import.meta.dir, "..");
const types: Record<string, string> = {
  ".ts": "text/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

export interface PageFile {
  body: string;
  type: string;
}

/**
 * By the path that the browser asks for. All are read at once when the service starts, so that an update in between
 * never mixes two versions. Only these can be asked for.
 */
export function readPageFiles(): Map<string, PageFile> {
  const files = new Map<string, PageFile>();
  const transpiler = new Bun.Transpiler({ loader: "ts", target: "browser" });
  // `words.ts` is for the commands too.
  for (const path of ["words.ts", ...readdirSync(join(source, "page")).map((name) => `page/${name}`)]) {
    const type = types[extname(path)];
    if (!type) continue;
    const text = readFileSync(join(source, path), "utf8");
    files.set(`/${path}`, { type, body: path.endsWith(".ts") ? transpiler.transformSync(text) : text });
  }
  return files;
}
