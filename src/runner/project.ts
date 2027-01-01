// Which project a run belongs to, on which branch and commit. It reads the files of git instead of calling it: on a
// busy computer git can take seconds, and every run would wait for it. What can't be read is left out.

import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export interface Project {
  /** The name of the git remote, the same for all copies and worktrees. Or else that of the folder. */
  project: string;
  branch: string | null;
  commit: string | null;
}

export function projectOf(folder: string): Project {
  const git = findGit(folder);
  if (!git) return { project: nameOf(folder), branch: null, commit: null };
  const head = read(join(git.own, "HEAD"))?.trim() ?? "";
  const ref = head.match(/^ref: (.+)$/)?.[1];
  // In the newer format of references the real branch is elsewhere, and this name stands for it.
  const branch = ref === "refs/heads/.invalid" ? null : (ref?.replace(/^refs\/heads\//, "") ?? null);
  return {
    project: remoteName(read(join(git.shared, "config")) ?? "") ?? nameOf(git.folder),
    branch,
    commit: ref ? commitOf(ref, git) : isCommit(head) ? head : null,
  };
}

interface Git {
  /** What belongs to this worktree alone, such as HEAD. */
  own: string;
  /** What all worktrees of the repo share. */
  shared: string;
  /** That of the repo, and for a worktree that of the main one. */
  folder: string;
}

function findGit(from: string): Git | null {
  for (let folder = resolve(from); ; folder = dirname(folder)) {
    const path = join(folder, ".git");
    const info = statSync(path, { throwIfNoEntry: false });
    if (info?.isDirectory()) return { own: path, shared: path, folder };
    if (info) {
      // A worktree or a submodule: a file that says where the rest is.
      const to = read(path)?.match(/^gitdir: (.+)$/m)?.[1];
      if (!to) return null;
      const own = resolve(folder, to.trim());
      const common = read(join(own, "commondir"))?.trim();
      if (!common) return { own, shared: own, folder };
      const shared = resolve(own, common);
      return { own, shared, folder: basename(shared) === ".git" ? dirname(shared) : shared };
    }
    if (dirname(folder) === folder) return null;
  }
}

function commitOf(ref: string, { own, shared }: Git): string | null {
  for (const folder of [own, shared]) {
    const commit = read(join(folder, ref))?.trim();
    if (commit && isCommit(commit)) return commit;
  }
  const packed = read(join(shared, "packed-refs"))?.split("\n").find((line) => line.trimEnd().endsWith(` ${ref}`));
  return packed?.split(" ")[0] ?? null;
}

const isCommit = (text: string) => /^[0-9a-f]{40,64}$/.test(text);

/** `origin`, or else the first one. */
function remoteName(config: string): string | null {
  const urls = new Map<string, string>();
  let remote: string | undefined;
  for (const line of config.split("\n")) {
    const section = line.match(/^\s*\[(.*)\]/)?.[1];
    if (section !== undefined) remote = section.match(/^remote "(.*)"$/)?.[1];
    const url = line.match(/^\s*url\s*=\s*(.+?)\s*$/)?.[1];
    if (remote !== undefined && url && !urls.has(remote)) urls.set(remote, url);
  }
  const url = urls.get("origin") ?? [...urls.values()][0];
  return url?.match(/([^/\\:]+?)(\.git)?[/\\]*$/)?.[1] ?? null;
}

const nameOf = (folder: string) => basename(folder).replace(/\.git$/, "") || folder;

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
