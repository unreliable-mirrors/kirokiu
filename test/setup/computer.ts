// A computer of its own for each test of setup and doctor: Claude Code's folder, kirokiu's, and the temporary one with
// the older queue.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { planSetup, planUndo } from "../../src/setup/plan.ts";
import { runPlan } from "../../src/setup/run-plan.ts";
import { kirokiu } from "../service/world.ts";

export class Computer {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "kirokiu setup ")));
  readonly places = { claude: join(this.root, "claude"), home: join(this.root, "home"), older: join(this.root, "temp/heavy-test-slots") };
  readonly memory = join(this.places.claude, "CLAUDE.md");
  readonly settings = join(this.places.claude, "settings.json");
  readonly config = join(this.places.home, "config.json");

  write(path: string, text: string | Uint8Array): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  read = (path: string): string | null => (existsSync(path) ? readFileSync(path, "utf8") : null);

  /** All files with their content, without the backups. */
  all(): Record<string, string> {
    const files = readdirSync(this.root, { recursive: true, withFileTypes: true }).filter((each) => each.isFile());
    const paths = files.map((each) => join(each.parentPath, each.name)).filter((path) => !path.includes("backups"));
    return Object.fromEntries(paths.sort().map((path) => [path, readFileSync(path, "utf8")]));
  }

  /** Answers every question with yes, unless told otherwise. */
  setup(ask: (() => boolean) | null = () => true) {
    return this.#run(false, ask);
  }

  undo(ask: (() => boolean) | null = () => true) {
    return this.#run(true, ask);
  }

  #run(isUndo: boolean, ask: (() => boolean) | null) {
    const said: string[] = [];
    const plan = isUndo ? planUndo(this.places) : planSetup(this.places);
    const isDone = runPlan(plan, { ask, isUndo, say: (line) => said.push(line) });
    return { isDone, said: said.join("\n"), changes: plan.changes.length };
  }

  /** The real command, in a process of its own. */
  kirokiu(words: string[], env: Record<string, string | undefined> = {}) {
    const temp = dirname(this.places.older);
    mkdirSync(temp, { recursive: true });
    const { exitCode, stdout, stderr } = Bun.spawnSync([...kirokiu, ...words], {
      cwd: this.root,
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: this.places.claude,
        KIROKIU_HOME: this.places.home,
        KIROKIU_RUN: undefined,
        CI: undefined,
        ...{ TEMP: temp, TMP: temp, TMPDIR: temp },
        ...env,
      },
    });
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
  }

  [Symbol.dispose](): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}
