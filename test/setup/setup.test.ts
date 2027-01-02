import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { aloneFlags } from "../../src/platform/detached.ts";
import { refreshCopies } from "../../src/setup/copies.ts";
import { usualPlaces } from "../../src/setup/places.ts";
import { planSetup } from "../../src/setup/plan.ts";
import { addImport, findImports, importOf } from "../../src/setup/rules-import.ts";
import { World } from "../service/world.ts";
import { Computer } from "./computer.ts";

const onWindows = process.platform === "win32";
const parsed = (text: string | null) => JSON.parse(text!.replace(/^\uFEFF/, ""));
const rules = readFileSync(join(import.meta.dir, "../../SOP.md"), "utf8");

const others = {
  model: "some-model",
  env: { A: "1.0" },
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./own.sh" }] }],
    Stop: [{ hooks: [{ type: "command", command: "say done" }] }],
  },
  permissions: { allow: ["Bash(ls)"] },
};

describe("setup on an empty computer", () => {
  const handlerIn = (home: string) => ({
    type: "command",
    command: expect.stringMatching(/bun(\.exe)?$/),
    args: [...aloneFlags, join(home, "kirokiu-hook.ts")],
    timeout: 10,
    onFailure: "continue",
  });

  test("adds the hook for commands and for what starts, and what it needs, and undo leaves nothing but the backups", () => {
    using computer = new Computer();
    const { memory, settings, places } = computer;
    expect(computer.setup()).toMatchObject({ isDone: true, changes: 1 });

    expect(computer.read(memory)).toBeNull();
    expect(computer.read(join(places.home, "kirokiu-rules.md"))).toBe(rules);
    const hooks = [handlerIn(places.home)];
    expect(parsed(computer.read(settings))).toEqual({
      hooks: { PreToolUse: [{ matcher: "Bash|PowerShell", hooks }], SessionStart: [{ hooks }], SubagentStart: [{ hooks }] },
    });

    expect(computer.undo()).toMatchObject({ isDone: true, changes: 1 });
    expect(computer.all()).toEqual({});
  });

  test("for all projects it adds the import, and the hook only for commands, and undo leaves nothing but the backups", () => {
    using computer = new Computer();
    const { memory, settings, places } = computer;
    expect(computer.setupForAll()).toMatchObject({ isDone: true, changes: 2 });

    expect(computer.read(memory)).toBe(`${importOf(places.home)}\n`);
    expect(computer.read(join(places.home, "kirokiu-rules.md"))).toBe(rules);
    expect(parsed(computer.read(settings))).toEqual({
      hooks: { PreToolUse: [{ matcher: "Bash|PowerShell", hooks: [handlerIn(places.home)] }] },
    });

    expect(computer.undo()).toMatchObject({ isDone: true, changes: 2 });
    expect(computer.all()).toEqual({});
  });

  // With both choices, in a project that takes part, in one that doesn't, and in a folder inside each.
  test("who gets the rules from what it adds, and whose commands are stopped", async () => {
    using computer = new Computer();
    for (const repo of ["joined", "other"]) computer.write(join(computer.root, repo, ".git/HEAD"), "");
    for (const folder of ["joined/deep/er", "other/deep/er"]) mkdirSync(join(computer.root, folder), { recursive: true });
    computer.write(join(computer.root, "joined/kirokiu.json"), '{ "heavy": ["bun test"] }');

    /** What Claude Code gets from all the hooks for that event, started as it starts them. */
    const ask = async (event: string, folder: string) => {
      const groups: any[] = parsed(computer.read(computer.settings)).hooks[event] ?? [];
      const input = { hook_event_name: event, tool_name: "Bash", tool_input: { command: "bun test" }, cwd: join(computer.root, folder) };
      const answers = groups.flatMap(({ hooks }) => hooks).map(({ command, args }) => {
        const env = { ...process.env, CI: undefined, KIROKIU_RUN: undefined };
        return Bun.spawn([command, ...args], { stdin: Buffer.from(JSON.stringify(input)), env, stderr: "inherit" }).stdout.text();
      });
      return (await Promise.all(answers)).join("");
    };
    const look = () =>
      Promise.all(
        ["joined", "joined/deep/er", "other", "other/deep/er"].map(async (folder) => {
          const [session, subagent, stopped] = await Promise.all(["SessionStart", "SubagentStart", "PreToolUse"].map((event) => ask(event, folder)));
          const has = (answer = "") => answer.includes(JSON.stringify(rules).slice(1, -1));
          return { folder, session: has(session), subagent: has(subagent), isStopped: stopped!.includes("kirokiu run test -- bun test") };
        }),
      );

    computer.setup();
    expect({ everywhere: computer.read(computer.memory), here: await look() }).toEqual({
      everywhere: null,
      here: [
        { folder: "joined", session: true, subagent: true, isStopped: true },
        { folder: "joined/deep/er", session: true, subagent: true, isStopped: true },
        { folder: "other", session: false, subagent: false, isStopped: false },
        { folder: "other/deep/er", session: false, subagent: false, isStopped: false },
      ],
    });

    // Everybody has them from CLAUDE.md, and nobody a second time.
    computer.setupForAll();
    expect({ everywhere: computer.read(computer.memory), here: await look() }).toEqual({
      everywhere: `${importOf(computer.places.home)}\n`,
      here: [
        { folder: "joined", session: false, subagent: false, isStopped: true },
        { folder: "joined/deep/er", session: false, subagent: false, isStopped: true },
        { folder: "other", session: false, subagent: false, isStopped: false },
        { folder: "other/deep/er", session: false, subagent: false, isStopped: false },
      ],
    });
  }, 30_000);
});

describe("which projects it is for", () => {
  test("setup says it before anything else, also if there is nothing to change", () => {
    using computer = new Computer();
    for (let time = 0; time < 2; time++) expect(computer.setup().said).toStartWith("This is only for projects with a kirokiu.json.");
    for (let time = 0; time < 2; time++) expect(computer.setupForAll().said).toStartWith("This is for every project on this computer");
  });

  test("it can be changed in both directions, and ends the same as if it had been chosen at once", () => {
    for (const before of [null, "# Mine\n"]) {
      using computer = new Computer();
      if (before !== null) computer.write(computer.memory, before);
      computer.write(computer.settings, settingsFiles["with four spaces and CRLF"]!);
      computer.setup();
      const some = computer.all();
      expect(computer.setupForAll()).toMatchObject({ isDone: true, changes: 2 });
      const all = computer.all();
      expect(all).not.toEqual(some);
      expect(computer.setup()).toMatchObject({ isDone: true, changes: 2 });
      expect(computer.all()).toEqual(some);
      computer.setupForAll();
      expect(computer.all()).toEqual(all);
      computer.undo();
      expect(computer.read(computer.memory)).toBe(before);
      expect(computer.read(computer.settings)).toBe(settingsFiles["with four spaces and CRLF"]!);
    }
  });

  test("the import stays until the hook that takes its place is there", () => {
    using computer = new Computer();
    computer.setupForAll();
    const all = computer.all();
    let asked = 0;
    const { said, isDone } = computer.setup(() => ++asked > 1);
    expect({ asked, isDone }).toEqual({ asked: 2, isDone: false });
    expect(said).toContain("CLAUDE.md keeps the line, as the hook that takes its place isn't set up");
    expect(computer.all()).toEqual(all);
  });

  test("lines of the user between two changes aren't shown as changed", () => {
    using computer = new Computer();
    computer.write(computer.settings, JSON.stringify({ hooks: { PreToolUse: [], Stop: [{ hooks: [{ type: "command", command: "mine" }] }] } }, null, 2));
    const { said } = computer.setup();
    expect(said).toContain('+     "SubagentStart": [');
    expect(said).not.toContain("mine");
  });
});

/** Each has something of the user in it, in a way of its own. */
const settingsFiles: Record<string, string> = {
  "with two spaces": `${JSON.stringify(others, null, 2)}\n`,
  "with tabs and no end of line": JSON.stringify(others, null, "\t"),
  "with four spaces and CRLF": `${JSON.stringify(others, null, 4)}\n`.replaceAll("\n", "\r\n"),
  "with a byte order mark": `\uFEFF${JSON.stringify(others, null, 2)}\r\n`,
  "in one line": JSON.stringify(others),
  "without hooks": '{\n  "model": "x"\n}\n',
  "with hooks for something else": '{\n  "hooks": {\n    "Stop": [ { "hooks": [] } ]\n  },\n  "a": 1\n}\n',
  "with odd spaces": '\n{ "a" :1.50 ,\n\n "hooks":{"PreToolUse":[ {"matcher":"Bash","hooks":[ {"type":"command","command":"x {[\\"] }"} ]} ]}\n , "b":[ ] }',
  "with the same name twice": '{\n  "hooks": {},\n  "hooks": { "PreToolUse": [{ "hooks": [] }] }\n}\n',
  "that is an empty object": "{}\n",
};

const memoryFiles: Record<string, string> = {
  "with an end of line": "# Mine\n\nBe short.\n",
  "without an end of line": "# Mine\n\nBe short.",
  "with CRLF": "# Mine\r\n\r\nBe short.\r\n",
  "with CRLF and no end of line": "# Mine\r\nBe short.",
  "with a byte order mark": "\uFEFF# Mine\n",
  "with empty lines at the end": "# Mine\n\n\n",
  "with an open code block at the end": "# Mine\n```\n@no/import\n",
  "with an open comment at the end": "# Mine\n<!-- later\n",
  "with other imports": "@~/other.md\n\n- see @docs/kirokiu.md\n",
};

describe("files that already have other content", () => {
  describe.each(Object.entries(settingsFiles))("settings %s", (_, before) => {
    test("adding keeps every other setting, adding twice changes nothing, and undo gives the same bytes back", () => {
      using computer = new Computer();
      computer.write(computer.settings, before);
      computer.setup();
      const after = computer.read(computer.settings)!;
      const { hooks, ...rest } = parsed(after);
      const { hooks: hooksBefore = {}, ...restBefore } = parsed(before);
      expect(rest).toEqual(restBefore);
      const start = [{ hooks: [{ type: "command" }] }];
      const added = { PreToolUse: [...(hooksBefore.PreToolUse ?? []), { matcher: "Bash|PowerShell" }], SessionStart: start, SubagentStart: start };
      expect(hooks).toMatchObject({ ...hooksBefore, ...added });
      // One kind of line end, and that of the file.
      expect(after.replaceAll("\r\n", "").includes("\n")).toBe(before.replaceAll("\r\n", "").includes("\n"));

      const all = computer.all();
      expect(computer.setup()).toMatchObject({ isDone: true, changes: 0 });
      expect(computer.all()).toEqual(all);

      computer.undo();
      expect(computer.read(computer.settings)).toBe(before);
    });
  });

  describe.each(Object.entries(memoryFiles))("CLAUDE.md %s", (_, before) => {
    test("adding keeps every other line, adding twice changes nothing, and undo gives the same bytes back", () => {
      using computer = new Computer();
      const { claude, home } = computer.places;
      computer.write(computer.memory, before);
      computer.setupForAll();
      const after = computer.read(computer.memory)!;
      expect(findImports(after, claude).map(({ path }) => path)).toEqual([join(home, "kirokiu-rules.md")]);
      expect(after.replace(importOf(home), "").replace(/\r?\n/g, "")).toBe(before.replace(/\r?\n/g, ""));

      const all = computer.all();
      expect(computer.setupForAll()).toMatchObject({ changes: 0 });
      expect(computer.all()).toEqual(all);

      computer.undo();
      expect(computer.read(computer.memory)).toBe(before);
    });
  });

  test("new lines get the indentation of the file", () => {
    using computer = new Computer();
    computer.write(computer.settings, settingsFiles["with tabs and no end of line"]!);
    computer.setup();
    const all = structuredClone(others);
    const { PreToolUse, SessionStart, SubagentStart } = parsed(computer.read(computer.settings)).hooks;
    all.hooks.PreToolUse.push(PreToolUse[1]);
    Object.assign(all.hooks, { SessionStart, SubagentStart });
    expect(computer.read(computer.settings)).toBe(JSON.stringify(all, null, "\t"));
  });

  test("an empty file stays one after undo, as the user made it", () => {
    using computer = new Computer();
    computer.write(computer.memory, "");
    computer.setupForAll();
    computer.undo();
    expect(computer.read(computer.memory)).toBe("");
  });
});

describe("what the user changed since", () => {
  test("undo takes only its own hook, whatever was changed in it or around it", () => {
    using computer = new Computer();
    computer.write(computer.settings, settingsFiles["with two spaces"]!);
    computer.setup();
    const now = parsed(computer.read(computer.settings));
    now.hooks.PreToolUse.reverse();
    now.hooks.PreToolUse[0].matcher = "Bash";
    now.hooks.PreToolUse[0].hooks[0].timeout = 3;
    now.hooks.PreToolUse[0].hooks.push({ type: "command", command: "./second.sh" });
    now.model = "other";
    computer.write(computer.settings, JSON.stringify(now));
    expect(computer.setup()).toMatchObject({ changes: 0 });

    computer.undo();
    now.hooks.PreToolUse[0].hooks.shift();
    delete now.hooks.SessionStart;
    delete now.hooks.SubagentStart;
    expect(parsed(computer.read(computer.settings))).toEqual(now);
  });

  test("an import that was moved or edited is known: nothing is added, and undo leaves the words around it", () => {
    using computer = new Computer();
    const { home } = computer.places;
    const full = `@${join(home, "kirokiu-rules.md").replaceAll("\\", "/").replaceAll(" ", "\\ ")}`;
    const text = `${full}\n# Mine\n- Heavy runs: ${full} (always)\n\`${full}\`\n`;
    computer.write(computer.memory, text);
    computer.setupForAll();
    expect(computer.read(computer.memory)).toBe(text);
    computer.undo();
    expect(computer.read(computer.memory)).toBe(`# Mine\n- Heavy runs: (always)\n\`${full}\`\n`);
  });

  test("an import or a hook that leads to another folder is put right, and not added a second time", () => {
    using computer = new Computer();
    computer.write(computer.memory, "# Mine\n@~/elsewhere/kirokiu-rules.md\nBe short.\n");
    const handler = { type: "command", command: "/old/bun", args: ["/old/kirokiu-hook.ts"], timeout: 3 };
    computer.write(computer.settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [handler] }] } }, null, 2));
    computer.setupForAll();
    expect(computer.read(computer.memory)).toBe(`# Mine\n${importOf(computer.places.home)}\nBe short.\n`);
    const { PreToolUse } = parsed(computer.read(computer.settings)).hooks;
    expect(PreToolUse).toEqual([
      { matcher: "Bash", hooks: [{ type: "command", command: expect.any(String), args: [...aloneFlags, join(computer.places.home, "kirokiu-hook.ts")], timeout: 3 }] },
    ]);
  });

  test("a file that setup made stays after undo if the user has written into it", () => {
    using computer = new Computer();
    computer.setupForAll();
    computer.write(computer.memory, `${computer.read(computer.memory)}Be short.\n`);
    computer.undo();
    expect(computer.read(computer.memory)).toBe("Be short.\n");
  });
});

describe("a file that can't be changed without damage is left alone and named", () => {
  const broken: Record<string, [string | Uint8Array, string]> = {
    "broken JSON": ['{ "a": 1', "isn't valid JSON"],
    "comments": ['{\n  // mine\n  "a": 1\n}', "isn't valid JSON"],
    "a comma at the end": ['{ "a": 1, }', "isn't valid JSON"],
    "a list": ["[]", "isn't an object"],
    "hooks that are no object": ['{ "hooks": [] }', "isn't an object"],
    "a PreToolUse that is no list": ['{ "hooks": { "PreToolUse": {} } }', "isn't a list"],
    "a SessionStart that is no list": ['{ "hooks": { "SessionStart": "x" } }', "isn't a list"],
    "UTF-16": [Buffer.from('\uFEFF{ "a": 1 }', "utf16le"), "isn't UTF-8 text"],
  };
  test.each(Object.entries(broken))("%s", (_, [content, why]) => {
    using computer = new Computer();
    computer.write(computer.settings, content);
    const { isDone, said } = computer.setupForAll();
    expect(isDone).toBe(false);
    expect(said).toContain(`Left alone: `);
    expect(said).toContain(computer.settings);
    expect(said).toContain(why);
    expect(Buffer.from(readFileSync(computer.settings)).equals(Buffer.from(content as string))).toBe(true);
    // The other file is not held up by it.
    expect(computer.read(computer.memory)).toContain("kirokiu-rules.md");
    expect(computer.undo().isDone).toBe(false);
    expect(Buffer.from(readFileSync(computer.settings)).equals(Buffer.from(content as string))).toBe(true);
  });

  test("one that is read-only", () => {
    using computer = new Computer();
    computer.write(computer.settings, "{}\n");
    chmodSync(computer.settings, 0o444);
    // To root nothing is read-only.
    if (!onWindows && process.getuid!() === 0) return;
    expect(computer.setup().said).toContain(`${computer.settings} is read-only`);
    expect(computer.read(computer.settings)).toBe("{}\n");
    chmodSync(computer.settings, 0o644);
  });

  test("one that somebody else changes between the question and the answer", () => {
    using computer = new Computer();
    computer.write(computer.settings, "{}\n");
    const plan = planSetup(computer.places);
    computer.write(computer.settings, '{ "new": 1 }\n');
    expect(() => plan.changes.find(({ file }) => file === computer.settings)!.make()).toThrow("was changed by somebody else just now");
    expect(computer.read(computer.settings)).toBe('{ "new": 1 }\n');
    expect(readdirSync(computer.places.claude)).toEqual(["settings.json"]);
  });
});

describe("what is around the content stays too", () => {
  // Windows lets only some users make links.
  const canLink = (() => {
    using computer = new Computer();
    try {
      symlinkSync(join(computer.root, "a"), join(computer.root, "b"));
      return true;
    } catch {
      return false;
    }
  })();

  test.if(canLink)("a link stays a link, and the file it leads to is changed", () => {
    using computer = new Computer();
    const real = join(computer.root, "dotfiles/settings.json");
    computer.write(real, settingsFiles["with two spaces"]!);
    mkdirSync(computer.places.claude);
    symlinkSync(real, computer.settings);
    computer.setup();
    expect(computer.read(real)).toContain("kirokiu-hook.ts");
    computer.undo();
    expect(computer.read(real)).toBe(settingsFiles["with two spaces"]!);
    renameSync(real, `${real}.moved`);
    expect(computer.setup().said).toContain(`${computer.settings} is a link to a file that isn't there`);
  });

  test.if(!onWindows)("the rights of the file", () => {
    using computer = new Computer();
    computer.write(computer.settings, "{}\n");
    chmodSync(computer.settings, 0o640);
    computer.setup();
    expect(statSync(computer.settings).mode & 0o777).toBe(0o640);
  });

  test.if(onWindows)("the rights that the user gave to the file on Windows", () => {
    using computer = new Computer();
    computer.write(computer.settings, "{}\n");
    const icacls = (...words: string[]) => Bun.spawnSync(["icacls", computer.settings, ...words]).stdout.toString();
    // Guests may read it.
    icacls("/grant", "*S-1-5-32-546:(R)");
    const before = icacls();
    computer.setup();
    expect(computer.read(computer.settings)).toContain("kirokiu-hook.ts");
    expect(icacls()).toBe(before);
  });

  test("the file as it was is kept before each change, where only the user can read it", () => {
    using computer = new Computer();
    const before = settingsFiles["in one line"]!;
    computer.write(computer.settings, before);
    expect(computer.setup().said).toContain("As it was before: ");
    const after = computer.read(computer.settings)!;
    computer.undo();
    const folder = join(computer.places.home, "backups");
    const kept = readdirSync(folder).filter((name) => name.endsWith("-settings.json"));
    expect(kept.map((name) => readFileSync(join(folder, name), "utf8")).sort()).toEqual([before, after].sort());
    if (!onWindows) expect(statSync(folder).mode & 0o777).toBe(0o700);
  });
});

describe("nothing is changed that nobody agreed to", () => {
  test("each change is shown before the question, and no leaves the file as it is", () => {
    using computer = new Computer();
    computer.write(computer.settings, settingsFiles["with two spaces"]!);
    computer.write(computer.memory, "# Mine\n");
    const all = computer.all();
    const { said, isDone } = computer.setupForAll(() => false);
    expect(computer.all()).toEqual(all);
    expect(isDone).toBe(true);
    expect(said).toContain(`1 of 2: ${computer.memory}\n`);
    expect(said).toContain(`\n    + ${importOf(computer.places.home)}\n`);
    expect(said).toContain('\n    +         "matcher": "Bash|PowerShell",\n');
    expect(said).not.toContain("some-model");
  });

  test("without a terminal it only shows them, says so and fails, and --yes makes them", () => {
    using computer = new Computer();
    const { exitCode, stdout } = computer.kirokiu(["setup"]);
    expect({ exitCode, all: computer.all() }).toEqual({ exitCode: 1, all: {} });
    expect(stdout).toContain("Nothing was changed, as there is no terminal to ask on. To make this change: kirokiu setup --yes");

    expect(computer.kirokiu(["setup", "--yes"])).toMatchObject({ exitCode: 0, stderr: "" });
    expect(computer.read(computer.memory)).toBeNull();
    const again = computer.kirokiu(["setup"]);
    expect(again).toMatchObject({ exitCode: 0, stdout: expect.stringMatching(/\nEverything is set up already. Nothing was changed.\n$/), stderr: "" });

    const forAll = computer.kirokiu(["setup", "--all-projects"]);
    expect(forAll).toMatchObject({ exitCode: 1, stdout: expect.stringContaining("To make these changes: kirokiu setup --all-projects --yes") });
    expect(computer.kirokiu(["setup", "--all-projects", "--yes"]).exitCode).toBe(0);
    expect(computer.read(computer.memory)).toContain("kirokiu-rules.md");

    expect(computer.kirokiu(["setup", "--undo"]).exitCode).toBe(1);
    expect(computer.kirokiu(["setup", "--undo", "--yes"]).exitCode).toBe(0);
    expect(computer.all()).toEqual({});
    expect(computer.kirokiu(["setup", "--undo"])).toEqual({ exitCode: 0, stdout: "There is nothing to take back.\n", stderr: "" });
  }, 60_000);
});

describe("the bridge", () => {
  test("is only offered if the folder of the older queue is there", () => {
    using computer = new Computer();
    computer.setup();
    expect(computer.read(computer.config)).toBeNull();
    mkdirSync(computer.places.older, { recursive: true });
    const { said, changes } = computer.setup();
    expect({ changes, config: computer.read(computer.config) }).toEqual({ changes: 1, config: '{\n  "bridge": true\n}\n' });
    expect(said).toContain("kirokiu service stop");
    expect(computer.setup()).toMatchObject({ changes: 0 });
    computer.undo();
    expect(Object.keys(computer.all())).toEqual([]);
  });

  test("other settings stay, and undo gives the same bytes back", () => {
    using computer = new Computer();
    mkdirSync(computer.places.older, { recursive: true });
    const before = '{\r\n    "port": 5000,\r\n    "ordinaryPlace": { "processors": 2 }\r\n}';
    computer.write(computer.config, before);
    computer.setup();
    expect(parsed(computer.read(computer.config))).toEqual({ port: 5000, ordinaryPlace: { processors: 2 }, bridge: true });
    computer.undo();
    expect(computer.read(computer.config)).toBe(before);
  });

  test("what the user decided stays: false isn't changed by setup, nor true by undo", () => {
    using computer = new Computer();
    mkdirSync(computer.places.older, { recursive: true });
    for (const decided of ['{ "bridge": false }', '{ "bridge": true }']) {
      computer.write(computer.config, decided);
      computer.setup();
      computer.undo();
      expect(computer.read(computer.config)).toBe(decided);
    }
  });

  test("a config.json with mistakes is left alone and named", () => {
    using computer = new Computer();
    mkdirSync(computer.places.older, { recursive: true });
    computer.write(computer.config, '{ "prot": 1 }');
    expect(computer.setup().said).toContain('"prot" is not a setting');
    expect(computer.read(computer.config)).toBe('{ "prot": 1 }');
  });
});

describe("where the import leads", () => {
  test("from ~ where that is possible, with / and a \\ before each space", () => {
    expect(importOf(join(homedir(), ".kirokiu"))).toBe("@~/.kirokiu/kirokiu-rules.md");
    expect(importOf(join(homedir(), "my tools/kiro"))).toBe("@~/my\\ tools/kiro/kirokiu-rules.md");
    const elsewhere = onWindows ? "X:\\my tools" : "/opt/my tools";
    expect(importOf(elsewhere)).toBe(`@${onWindows ? "X:" : "/opt"}/my\\ tools/kirokiu-rules.md`);
    for (const home of [join(homedir(), "my tools/kiro"), elsewhere]) {
      expect(findImports(addImport("", "/x", home), "/x").map(({ path }) => path)).toEqual([join(home, "kirokiu-rules.md")]);
    }
  });

  test("what is in code or in a comment is no import", () => {
    const line = "@~/.kirokiu/kirokiu-rules.md";
    for (const text of [`\`${line}\``, `\`\`\`\n${line}\n\`\`\``, `~~~~ md\n\`\`\`\n${line}\n~~~~\n`, `<!--\n${line}\n-->`, `me${line}`]) {
      expect({ text, found: findImports(text, "/x").length }).toEqual({ text, found: 0 });
    }
    expect(findImports(`\`\`\`\na\n\`\`\`\n${line}\n\`b\` ${line}`, "/x")).toHaveLength(2);
  });

  test("the copies follow an update, but only on a computer that was set up", () => {
    using computer = new Computer();
    const { home } = computer.places;
    mkdirSync(home);
    refreshCopies(home);
    expect(readdirSync(home)).toEqual([]);
    computer.setup();
    const all = computer.all();
    for (const name of ["kirokiu-rules.md", "kirokiu-hook.ts"]) writeFileSync(join(home, name), "older");
    refreshCopies(home);
    expect(computer.all()).toEqual(all);
    rmSync(join(home, "kirokiu-hook.ts"));
    expect(computer.setup()).toMatchObject({ isDone: true, changes: 1 });
    expect(computer.all()).toEqual(all);
  });
});

test("a service renews the copies when it starts", async () => {
  await using world = await World.open();
  const copy = join(world.home, "kirokiu-rules.md");
  writeFileSync(copy, "older");
  await world.service();
  expect(readFileSync(copy, "utf8")).toBe(rules);
  expect(existsSync(join(world.home, "kirokiu-hook.ts"))).toBe(false);
}, 30_000);

test("a test that forgets to say where to look reaches nothing real, and can make nothing", () => {
  const { claude, home } = usualPlaces();
  for (const folder of [claude, home]) {
    expect(folder).toStartWith(join(import.meta.dir, "../nowhere.ts"));
    expect(existsSync(folder)).toBe(false);
    expect(() => mkdirSync(folder, { recursive: true })).toThrow();
  }
  expect(usualPlaces({})).toMatchObject({ claude: join(homedir(), ".claude"), home: join(homedir(), ".kirokiu") });
});
