# kirokiu

One queue for all the heavy work that coding agents start on a computer.

Several agents in several projects each run their test suites, and together they use up the processor and the memory: tests pass their time limits, and agents get stuck. With kirokiu every heavy command asks for a turn. Kirokiu learns what each one costs, runs as many at once as really fit, and shows it all on a local dashboard.

**Version 0.1 has the queue and the [dashboard](#the-dashboard).** The design is in [kirokiu-docs](https://github.com/unreliable-mirrors/kirokiu-docs), and the work is in the [issues](https://github.com/unreliable-mirrors/kirokiu/issues).

- **For Windows, macOS and Linux,** on [Bun](https://bun.sh).
- **Everything stays on your computer.** No account, no telemetry.
- [The rules for agents](SOP.md) are one page, the same for every project.

## Installing it
It needs Bun 1.5 or newer: `bun --version` tells, and `bun upgrade` renews it.

```sh
bun install -g github:unreliable-mirrors/kirokiu
kirokiu setup      # shows each change, and asks before it makes it
kirokiu doctor     # says whether all is well
```

If `kirokiu` isn't found then, add the folder that `bun pm bin -g` prints to your `PATH`, and open a new terminal. On Alpine Linux, call `apk add coreutils` first: kirokiu needs an `env` that knows `-S`, and the one of BusyBox only prints its usage.

```sh
kirokiu run test -- bun run test     # waits for its turn, then runs
kirokiu queue                        # who runs, who waits, and why
kirokiu tail 42                      # follows the output of run 42
kirokiu wait 42                      # ends when it does, with its exit code
kirokiu stats                        # what each sort of run costs
kirokiu open                         # the dashboard, in the browser
```

The first run waits for about 10 seconds, as a service that has just started lets nobody go.

**Kirokiu concerns only the projects that join:** each one does so with [a `kirokiu.json`](#in-a-project) that says what is heavy in it. In all others agents work as if it weren't installed. You can also [choose every project](#every-project).

### Updating it
```sh
bun update -g kirokiu
```

- **You can do it at any time:** what runs goes on, what waits keeps its place, and the next command starts the new service.
- **Installing it again changes nothing,** as Bun keeps the version that it has. And GitHub may take a minute to hand out a new one.
- **Was it set up before projects could join one by one?** Then the rules still count in every project. Call `kirokiu setup` once more to change that.
- **There is no way back to an older version** with the same `~/.kirokiu/`: an older one may not know a newer database or setting, and says so.

### Removing it
When nothing runs and nothing waits:

```sh
kirokiu setup --undo
kirokiu service stop
bun remove -g kirokiu
```

Then delete the folder `~/.kirokiu/`. It has the history, the logs, and the copies of the files that setup changed.

## Running something
`kirokiu run [--long | --alone] [--work N] [--by WHO] <name> -- <command...>`

- **The command** gets the folder, environment, input and arguments of its caller as they are, and `KIROKIU_RUN` with the number of the run. It is one program with its arguments. For a line of the shell: `sh -c "..."`, or `cmd /c "..."`.
- **The `.env`, `bunfig.toml` and `tsconfig.json` of that folder** are for the command alone: kirokiu itself is a program for Bun, and reads none of them. But `BUN_OPTIONS` in the environment counts for every program for Bun, and so for kirokiu too.
- **Its output** comes as it is, and is kept in `logs/<id>.log`, the first 50 MB of it. So the command writes to a pipe and not to a terminal, and most programs then leave out colours and progress bars. Many bring the colours back with `FORCE_COLOR=1`.
- **While it waits** it says on the error output at which place, why, and when it is expected to start, and again only when the place changes. One that starts at once says nothing.
- **It ends with the command's exit code.** Kirokiu's own are 64 (wrong usage), 69 (no service can be started, and nothing was run), 71 (the system refused what is needed to end a command safely), 126 (the command can't be started) and 127 (there is no such command). One that was stopped ends with 128 and the number of the signal, such as 130 for Ctrl+C.
- **Stopping it ends everything that the command started,** and so does the end of the command. Nothing stays behind in the background.
- **Inside another run** (`KIROKIU_RUN` is set) **and on CI** (`CI` is set, and isn't `false` or `0`) it runs the command at once, without the service and without a log of its own.
- **It gives way to your own programs:** the command and all that it starts run a little below normal priority. With processors to spare that changes nothing. One that has a lower priority already keeps it. Kirokiu itself stays at the normal one.

## Giving way
When runs want every processor, the system serves the programs with a normal priority first, such as your editor and browser. Nothing has to be set for it.

- **Windows:** the command has the priority "below normal".
- **macOS:** its work counts as "utility" (`taskpolicy -c utility`), and it has a `nice` of 10, which macOS itself doesn't heed.
- **Linux:** it has a `nice` of 10. Its whole session gets that too (`/proc/<id>/autogroup`), as most systems divide the processors among sessions first. What the command starts in yet another session has only the `nice`. And where cgroups divide the processors, as in containers and on some desktops, `nice` doesn't reach past its own group.
- **If it can't be set,** as on a computer without `nice`, the run goes on as if nothing were.
- **A `hold` changes no priority,** as its caller isn't kirokiu's.
- **A service that was started from inside a run** goes back to the normal priority on Windows. macOS and Linux don't let a user do that, so there it stays lower, and `service.log` and `kirokiu doctor` say so. `kirokiu service stop`, and the next command outside of a run starts a normal one.

## Staying awake
While something runs, the service asks the system not to go to sleep by itself, and takes that back within about 2 seconds after the last run ends. A `hold` that has its turn counts too, and what only waits doesn't. The screen may go off, and who closes the lid or chooses to sleep still gets that.

- **With a battery below 20%, and not plugged in,** the computer may sleep. That is looked at every 30 seconds.
- **Windows:** `powercfg /requests`, as an administrator, shows the request. On a laptop with Modern Standby that runs on battery, [Windows ends it](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest) 5 minutes after the time at which it would have gone to sleep. So plug it in for long runs.
- **macOS:** `pmset -g assertions` shows it. It counts on battery too.
- **Linux:** only where logind sends the computer to sleep (`IdleAction` in `logind.conf`), and `systemd-inhibit --list` shows it. **GNOME and KDE have an automatic suspend of their own, which doesn't heed this:** turn it off for long runs. KDE may leave the screen on meanwhile. Without logind, as in most containers, nothing is asked, and nothing else changes.
- **If the system refuses,** runs go on all the same, and `service.log` says why. `kirokiu doctor` tries whether it works.
- **`"keepAwake": false`** in `config.json` turns it off.
- **If the computer slept during a run after all,** kirokiu doesn't learn from it how long such a run takes, nor how many processors it uses.

## Setting up a computer
`kirokiu setup` shows each change exactly and asks before it makes it. Without a terminal to ask on it changes nothing, unless you give `--yes`.

- **A hook in `~/.claude/settings.json`.** Claude Code calls it before each shell command, and it stops those that [`kirokiu.json`](#kirokiujson) of the repo lists as heavy. It is also called when a session or a subagent starts, and gives it [the rules](SOP.md), about 500 tokens, if the project has a `kirokiu.json`.
- **`"bridge": true`,** only if the folder of [the older queue](#the-older-queue) is there.

Nothing else in these files changes, not even a space, and calling it again changes nothing. Each file is first kept in `~/.kirokiu/backups/`. One that can't be changed safely, such as broken JSON or a read-only file, is left alone and named. With `CLAUDE_CONFIG_DIR` set, that folder counts instead of `~/.claude`. Sessions that are open already may not get the rules: start them again.

- **The rules and the hook are copies** in `~/.kirokiu/`, so don't edit them: the service renews them when it starts, and after an update the next run starts a new one.
- **`kirokiu setup --undo`** takes back only what setup changed, also if you have edited the files since.
- **`kirokiu doctor`** checks Bun, `PATH`, the folder, the service, its port, whether the computer stays awake, the rules, the hook, the bridge and the `kirokiu.json` of the repo you are in. It says for each how to repair it, changes nothing, and ends with 1 if something is wrong.

### Every project
`kirokiu setup --all-projects` gives agents the rules in every project on the computer, also without a `kirokiu.json`. Instead of the hook it is then one line in `~/.claude/CLAUDE.md` that gives them: `@~/.kirokiu/kirokiu-rules.md`. `kirokiu setup` changes it back, and `kirokiu doctor` says which of the two is set.

| | Only projects that join | Every project |
|---|---|---|
| **Heavy work of other projects** | runs outside the queue, at any time. Kirokiu doesn't know of it, and only sees that less memory is free | asks for its turn, as far as agents follow the rules |
| **If kirokiu doesn't work** | agents stop only in the projects that joined | agents stop before heavy work everywhere, as the rules say |
| **Tokens** | about 500 for each session and subagent in those projects | about 500 in every session |
| **Subagents of the kinds Explore and Plan** | get the rules | don't, as Claude Code gives them no `CLAUDE.md` |

Commands are stopped only where a `kirokiu.json` lists them, with both.

## In a project
**A project joins with a `kirokiu.json`** in its folder, and leaves when that is deleted. It needs no copy of the rules. Commit the file, so that worktrees and other computers have it too.

- **It counts for the whole repo,** also for an agent that starts in a folder inside it.
- **An agent that starts in the folder that holds your repos** gets the rules too if one right below has joined, with the names of those that have. This isn't so in your user's own folder and at the root of a disk.
- **An agent that goes to such a project later** doesn't get them, but what is listed as heavy is stopped there all the same, with what to write instead.

### kirokiu.json
The commands that must not start without a turn:

```json
{ "heavy": ["bun test", "bun run simulate *"] }
```

An agent that starts one of them gets it back with what to write instead, such as `cd app && kirokiu run test -- bun test`.

- **`{ "heavy": [] }`** is enough to join. Agents then get the rules, and nothing is stopped.
- **Scripts that already call kirokiu don't belong in the list,** nor those that use the launcher: they ask for their turn by themselves. List what is behind them.
- **Options make no difference,** wherever they stand: `bun test --bail` is stopped too. **A name or a file behind it does:** `bun test one.test.ts` is only a part, and starts at once. With ` *` at its end, a command is heavy whatever follows.
- **It is found** behind `cd x &&`, `;`, pipes, variables, `timeout`, `$(...)`, in blocks and loops, and in `bash -c "..."`, `cmd /c` and `powershell -Command`. In a commit message, an `echo`, a `grep` or a comment it is only text.
- **It is a guard against mistakes and no wall.** It doesn't see what a script or another program starts, a command in a variable, `eval`, `xargs`, `npx` or an alias, nor another way to write it: `bun test:slow` isn't `bun run test:slow`. If something is wrong with the hook or with `kirokiu.json`, everything goes ahead: `kirokiu doctor` tells.
- **Inside a turn and on CI** it stops nothing.

### The launcher
[`examples/heavy.ts`](examples/heavy.ts) is for the scripts of a project. Copy it as it is, and it never has to change:

```json
"scripts": { "test:slow": "bun scripts/heavy.ts test:slow -- bun test slow" }
```

On CI it runs the command directly, without kirokiu. Otherwise it calls `kirokiu run`, and if that isn't installed it runs nothing, ends with 127 and says how to install it. Arguments, input, output, signals and the exit code pass through, and ending the launcher by force ends kirokiu and its command too. On macOS and Linux that isn't so for what stands above it, such as `bun run`: end its whole process group.

## Looking at the queue
`kirokiu queue [--json]` has one line for each run: first those that run, and then those that wait, the next one first. With the bridge on, those that have a place in the older queue are between them. **If the service can't be asked it says so and ends with 69,** and its output is empty: no answer never looks like an empty queue. If no service runs it starts one, as runs go on without it, and only the service can tell which ones still live.

`--json` gives the same to programs. Something may be added to it, but nothing is renamed or left out, and nothing changes its meaning:

```json
{
  "now": 1767261900000,
  "beginning": false,
  "pausedSince": null,
  "running": [
    {
      "id": 41, "name": "test", "project": "a-game", "folder": "/home/me/a-game", "branch": "main",
      "command": ["bun", "run", "test"], "requester": "me", "kind": "ordinary", "hold": false,
      "askedAt": 1767261600000,
      "expected": { "processors": 4, "memoryGiB": 6, "ms": 600000 },
      "startedAt": 1767261660000, "expectedEnd": 1767262260000,
      "processors": null, "memoryGiB": null
    }
  ],
  "waiting": [
    {
      "id": 42, "name": "benchmark", "project": "a-game", "folder": "/home/me/a-game", "branch": null,
      "command": [], "requester": null, "kind": "alone", "hold": true,
      "askedAt": 1767261840000,
      "expected": { "processors": 4, "memoryGiB": 6, "ms": 600000 },
      "place": 1,
      "reasons": [{ "type": "wants-alone", "text": "it wants the computer for itself, and another run goes on" }],
      "expectedStart": 1767262260000
    }
  ],
  "older": {
    "folder": "/tmp/heavy-test-slots", "places": 2,
    "holders": [{ "place": 1, "label": "another game's tests", "pid": 1234, "since": 1767261700000 }],
    "troubles": []
  }
}
```

- **Times** are milliseconds since 1970, and `ms` is a duration.
- **`beginning`:** the service has just started. Nobody new goes for a few seconds.
- **`pausedSince`:** since when a person has [paused the queue](#the-dashboard), or null.
- **`kind`** is `ordinary`, `long` or `alone`. A `hold` has no `command`, as kirokiu doesn't know what its caller does.
- **`processors` and `memoryGiB` of a run** are what it uses now, and null until that is measured. In `expected` they are what is kept for it, unless it uses far more.
- **`place`** is null while a run finds its way back after a restart of the service, and `expectedStart` while it isn't known.
- **`reasons`:** `type` is one of `paused`, `beginning`, `low-memory`, `alone-runs`, `wants-alone`, `processors`, `memory`, `long-room`, `reserved`, `places`, `first-place`, `older-wants-alone`, `alone-gathers` and `older-files`. More may come. `text` is for people, and may change.
- **`older`** is [the older queue](#the-older-queue), and null while `bridge` is off. `holders` are those that have one of its places and aren't runs of kirokiu. `place` is null for one that wants them all. `troubles` are sentences for people.

`kirokiu tail [--all] <id>` prints the last 50 lines of a run, or everything, and then what comes until it ends. It works for one that ended, and for one that still waits it says so and goes on once it starts. The last line on the error output says how the run ended. It ends with 0 if it has shown the output to its end, **whatever the result**, with 1 if there is none to show (it was deleted, or the run is a `hold`), with 66 if there is no such run, and with 69 if the service can't be asked.

`kirokiu wait <id>` ends when the run does, or at once if it has ended, **with its exit code.** One that was stopped has 128 and the number of the signal. Its own are 66 (no such run), 69 (the service can't be asked) and 75 (the run ended without an exit code: it gave up waiting, or it was ended by force). With these it also says so on the error output, as a command may end with the same numbers.

A restart of the service disturbs neither of them.

## The dashboard
`kirokiu open` shows in the browser what the computer does, what runs and what waits, live. A click on a name shows the output of that run as it comes. It marks a run that has printed nothing and used no processor for 10 minutes, one that takes more than twice the expected time, one that took more memory than expected, and one that [counts for more processors](#what-a-run-costs) than expected, as others wait for these. Without a connection it says so, and since when what it shows is old.

**Its second page, the history,** shows what the heavy work costs and where time is lost: the time that runs took and waited each day, what most of it goes to, and how good the expectations were. Each sort of runs has a page of its own with how it changed, and its last runs with their output, as long as that is kept. It can show only one project, one who asks or some time, and its address says which, so you can keep it. But then the names in it are also in the history of your browser. The costs are those of `kirokiu stats`. It changes only when you look again.

**The dashboard is for a person, who can do there what no command does:**

- **Stop a run.** It asks first, with the name. The command is ended, with all that it started. Its caller gets the exit code 143, and reads that a person stopped it.
- **Take back the turn of a `hold`.** Kirokiu can't end the work of that script, and the page says so: the next ones start, and the script goes on beside them until you end it. `kirokiu hold` ends with 143, and says it on the error output, but most scripts won't look.
- **Move a run to the front.** It goes next, as soon as there is room.
- **Pause the queue.** What runs goes on, and nothing new starts until you let it go on, also after a restart of the service or the computer. `kirokiu queue` says it too.

**Who gets in:** the browser that `kirokiu open` opens, until the service ends. Then call it again, and pages that are still open go on by themselves. `kirokiu open --link` only prints a link, for another browser. A link works once, for 2 minutes. No other website can read the dashboard or do anything there, and nothing of it comes from the internet. But every program that runs as you can do what you can, and so get in too.

## A turn for a script
`kirokiu hold [--long | --alone] [--pid PID] <name>` is for a script that does its work itself. It prints `granted <id>` once it has the turn, and nothing else. What it says while it waits is on the error output.

- **It keeps the turn until its input closes,** or until the script ends in any way. After a closed input it ends with 0, and the run counts as passed, also if it closed because the script was killed: kirokiu doesn't know more. So it [only ever raises](#what-a-run-costs) what is expected.
- **Closing its input while it waits gives the place back.** It ends with 1 then, and never prints `granted`. Its input has to be a pipe that stays open: with `/dev/null` it gives up at once.
- **The script gives `KIROKIU_RUN=<id>` to what it starts,** so that a `kirokiu run` in there doesn't wait for its own turn.
- **Inside another turn it grants at once,** with the id of that turn. On CI it does so too, with 0, which counts as being inside a turn. So the script does the same everywhere.
- **If it ends by itself,** such as with 69 because no service can be started, the script has no turn.
- **It measures the program that called it,** with all that it starts, and never stops it. Start it directly: a shell that only calls `kirokiu` is passed over on Windows, and on macOS and Linux it mostly makes way by itself. Anything else in between, such as `npm run` or `bunx`, is taken for the caller. Then name the right one with `--pid`.

In this example several branches wait to be tested. The first that gets its turn tests all of them together, and the others let go. If there is room for two at once, they share the branches between them, and none is tested twice:

```ts
// bun gather.ts <branch>
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";

const files = () => readdirSync("gather");
const mine = encodeURIComponent(process.argv[2]!);
mkdirSync("gather", { recursive: true });
for (const file of files()) if (file.startsWith(`${mine}.`)) rmSync(`gather/${file}`);
writeFileSync(`gather/${mine}.waiting`, "");

/** The run that took this branch along. */
const leader = () => files().find((file) => file.startsWith(`${mine}.run-`))?.split(".run-")[1];

const hold = Bun.spawn(["kirokiu", "hold", "gathered tests"], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
let id: string | undefined;
const answer = hold.stdout.getReader().read().then(async ({ value }) => {
  id = new TextDecoder().decode(value).match(/^granted (\d+)\n/)?.[1];
  // No turn and no leader, so nothing may run. It has said why.
  if (!id && !leader()) process.exit(await hold.exited);
});

while (!id && !leader()) await Promise.race([answer, Bun.sleep(500)]);

/** Only one can rename a file, so each branch is tested once. */
const take = (branch: string) => {
  try {
    renameSync(`gather/${branch}.waiting`, `gather/${branch}.run-${id}`);
    return true;
  } catch {
    return false;
  }
};

if (!id || !take(mine)) {
  hold.stdin.end(); // Gives the place back.
  // Until the leader lets go, or is killed.
  await Bun.spawn(["kirokiu", "wait", leader()!], { stderr: "inherit" }).exited;
  process.exit(existsSync(`gather/${mine}.passed`) ? 0 : 1);
}

const others = files().filter((file) => file.endsWith(".waiting")).map((file) => file.slice(0, -".waiting".length));
const branches = [mine, ...others.filter(take)];
const tests = Bun.spawn(["bun", "run", "test:together", ...branches.map(decodeURIComponent)], {
  env: { ...process.env, KIROKIU_RUN: id },
  stdio: ["ignore", "inherit", "inherit"],
});
const exitCode = await tests.exited;
if (exitCode === 0) for (const branch of branches) writeFileSync(`gather/${branch}.passed`, "");
hold.stdin.end(); // Frees the turn.
await hold.exited;
process.exit(exitCode);
```

## What a run costs
Runs with the same name in the same project are of the same sort. The project is the name of the git remote, or else of the folder. Kirokiu measures each run with everything that it starts, and expects of the next one of its sort:

- **Memory:** the highest peak of the last 10 runs, plus 10%.
- **Processors:** what three out of four of the last 10 stayed under, on average over the run.
- **Time:** the median of the last 10 that passed. With `--work N`, for each unit of work.
- **With fewer than 3 runs that passed,** at least 4 processors and 6 GiB, and 10 minutes if none has passed yet.

Failed runs count for memory and processors, and runs that were stopped only for memory, and both only if they needed more than those that passed. A `hold` too can only raise what is expected, as kirokiu can't tell whether its work was done:

- **One that let go at once doesn't count,** which is one that took less than 10 seconds, and less than 10 seconds of one processor.
- **The others count** for memory and processors, and for the time with what three out of four of the last 10 stayed under. That time isn't used for a run with `--work`.
- **A sort that is only ever held** is never expected to need less than 4 processors, 6 GiB and 10 minutes.

A run that goes on using more than 1.5 times the processors expected of it, or any more memory, counts for what it uses. So others wait until there is room, and nothing that runs is stopped or slowed down for it.

On Windows the peak is exact; on macOS and Linux one that lasts less than 2 seconds may be missed. Measuring takes less than 1% of one processor.

`kirokiu stats` shows the sorts that ran last, and `kirokiu stats <name>` tells more about one. Both read only what is written down, and need no service.

## Who asked
Each run is kept with who asked for it: `--by`, or else the agent whose environment it is, or else the folder of the worktree. These variables tell the agent, the first one that is set:

| Variable | Agent | Known from |
|---|---|---|
| `CODEX_THREAD_ID` | Codex | its source |
| `GEMINI_CLI` | Gemini CLI | its documentation |
| `CURSOR_AGENT` | Cursor | [detect-agent](https://github.com/vercel/vercel/tree/main/packages/detect-agent) |
| `COPILOT_CLI` | GitHub Copilot | detect-agent |
| `OPENCODE` | OpenCode | detect-agent |
| `CLAUDECODE` | Claude Code | [its documentation](https://code.claude.com/docs/en/env-vars), and tried |
| `AI_AGENT` | the name in it | Claude Code sets it too, and others may |

Only the name is kept, and never the value of another variable, such as the number of a session or a token. Two agents of the same kind look the same, apart from their folder: use `--by` to tell them apart.

## Settings
Everything that kirokiu keeps is in `~/.kirokiu/`, or in the folder that `KIROKIU_HOME` names. Settings go in `config.json` there. All are optional, and these are the defaults:

```json
{
  "port": 4664,
  "memoryToSpareGiB": 2,
  "ordinaryPlace": { "processors": 4, "memoryGiB": 6 },
  "keepLogsDays": 14,
  "bridge": false,
  "keepAwake": true
}
```

The service reads them when it starts. After a change, `kirokiu service stop`: the next command starts it again, and no run is lost.

### The older queue
`"bridge": true` is only for computers where some projects still use the older queue, whose lock files are in `heavy-test-slots` in the temporary folder. Kirokiu then takes those files too, so that neither side starts more than both allow together. Until you turn it off, no more runs go at once than the older queue has places: one for every 4 processors and 6 GiB, and at least one.

- **The service's temporary folder counts,** which is that of the command that started it. `service.log` names the folder and the number of places. Older scripts with another `TEMP` or `TMPDIR` aren't seen.
- **If the files can't be used,** runs wait for 30 s and say why. Then they go on without the files, still never more than there are places, and `service.log` says so.
- **Turned on while runs go on,** those get files as far as there are any, and nothing new starts until there is room. **Turned off,** the files stay until the runs that have them end.

## The service
The first command that needs it starts it, for this user alone. It listens only on 127.0.0.1, and only programs that can read `service.json` can talk to it. `kirokiu service status` shows whether it runs, and `service.log` says what went wrong. It ends by itself if somebody deletes its folder.

`kirokiu service stop` ends it without touching the runs. If the computer is so busy that it doesn't answer, this waits up to 30 seconds, and then ends its process by force, once it is sure that it is the service. Nothing else ever does that: commands that find it slow wait or give up.

## Working on it
`bun install`, then `bun run check` for the typecheck and all tests. Each command is one file in `src/commands/`.

## License
[MIT](LICENSE). The typeface of the dashboard is [Martian Mono](https://github.com/evilmartians/mono) 1.1.0 by Evil Martians, unchanged, under the [SIL Open Font License 1.1](src/page/martian-mono-license.txt).
