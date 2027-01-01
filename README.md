# kirokiu

One queue for all the heavy work that coding agents start on a computer.

Several agents in several projects each run their test suites, and together they use up the processor and the memory: tests pass their time limits, and agents get stuck. With kirokiu every heavy command asks for a turn. Kirokiu learns what each one costs, runs as many at once as really fit, and shows it all on a local dashboard.

**Status: `kirokiu run` works, and a computer can be set up for it.** It waits for its turn, runs the command and keeps its output. But it has learned nothing yet: every run counts as 4 processors, 6 GiB and 10 minutes. `kirokiu setup`, `kirokiu doctor`, `kirokiu sop`, `kirokiu service`, `--version` and the help work too. The other commands say that they don't exist yet, and fail, so the queue can't be looked at yet, and there is no dashboard. The design is in [kirokiu-docs](https://github.com/unreliable-mirrors/kirokiu-docs), and the work is in the [issues](https://github.com/unreliable-mirrors/kirokiu/issues).

```sh
bun install -g github:unreliable-mirrors/kirokiu    # needs Bun 1.5 or newer
kirokiu setup                                       # asks before each change
```

```sh
kirokiu run test -- bun run test     # waits for its turn, then runs
```

What it will do besides:

```sh
kirokiu queue                        # who runs, who waits, and why
kirokiu tail 42                      # follow any run
kirokiu open                         # the dashboard
```

- **For Windows, macOS and Linux,** on [Bun](https://bun.sh).
- **Everything stays on your computer.** No account, no telemetry.
- [The rules for agents](SOP.md) are one page, the same for every project.

## Running something
`kirokiu run [--long | --alone] [--work N] [--by WHO] <name> -- <command...>`

- **The command** gets the folder, environment, input and arguments of its caller as they are, and `KIROKIU_RUN` with the number of the run. It is one program with its arguments. For a line of the shell: `sh -c "..."`, or `cmd /c "..."`.
- **Its output** comes as it is, and is kept in `logs/<id>.log`, the first 50 MB of it. So the command writes to a pipe and not to a terminal, and most programs then leave out colours and progress bars. Many bring the colours back with `FORCE_COLOR=1`.
- **While it waits** it says on the error output at which place, why, and when it is expected to start, and again only when the place changes. One that starts at once says nothing.
- **It ends with the command's exit code.** Kirokiu's own are 64 (wrong usage), 69 (no service can be started, and nothing was run), 71 (the system refused what is needed to end a command safely), 126 (the command can't be started) and 127 (there is no such command). One that was stopped ends with 128 and the number of the signal, such as 130 for Ctrl+C.
- **Stopping it ends everything that the command started,** and so does the end of the command. Nothing stays behind in the background.
- **Inside another run** (`KIROKIU_RUN` is set) **and on CI** (`CI` is set, and isn't `false` or `0`) it runs the command at once, without the service and without a log of its own.

## Setting up a computer
`kirokiu setup` shows each change exactly and asks before it makes it. Without a terminal to ask on it changes nothing, unless you give `--yes`.

- **One line in `~/.claude/CLAUDE.md`:** `@~/.kirokiu/kirokiu-rules.md`. Through it agents get [the rules](SOP.md), about 500 tokens in each session.
- **A hook in `~/.claude/settings.json`** that Claude Code calls before each shell command. It stops those that [`kirokiu.json`](#kirokiujson) of the repo lists as heavy.
- **`"bridge": true`,** only if the folder of [the older queue](#the-older-queue) is there.

Nothing else in these files changes, not even a space, and calling it again changes nothing. Each file is first kept in `~/.kirokiu/backups/`. One that can't be changed safely, such as broken JSON or a read-only file, is left alone and named. With `CLAUDE_CONFIG_DIR` set, that folder counts instead of `~/.claude`.

- **The rules and the hook are copies** in `~/.kirokiu/`, so don't edit them: the service renews them when it starts, and after an update the next run starts a new one.
- **`kirokiu setup --undo`** takes back only what setup changed, also if you have edited the files since. To remove kirokiu: that first, then `kirokiu service stop`, `bun remove -g kirokiu`, and delete `~/.kirokiu/`.
- **`kirokiu doctor`** checks Bun, `PATH`, the folder, the service, its port, the rules, the hook, the bridge and the `kirokiu.json` of the repo you are in. It says for each how to repair it, changes nothing, and ends with 1 if something is wrong.
- **Subagents** get `CLAUDE.md` too, as Claude Code's documentation has it, but not those of the kinds Explore and Plan. The hook is there for them all.

## In a project
### kirokiu.json
In the folder of the repo, the commands that must not start without a turn:

```json
{ "heavy": ["bun test", "bun run simulate *"] }
```

An agent that starts one of them gets it back with what to write instead, such as `cd app && kirokiu run test -- bun test`.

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

On CI it runs the command directly, without kirokiu. Otherwise it calls `kirokiu run`, and if that isn't installed it runs nothing, ends with 127 and says how to install it. Arguments, input, output, signals and the exit code pass through.

## Settings
Everything that kirokiu keeps is in `~/.kirokiu/`, or in the folder that `KIROKIU_HOME` names. Settings go in `config.json` there. All are optional, and these are the defaults:

```json
{
  "port": 4664,
  "memoryToSpareGiB": 2,
  "ordinaryPlace": { "processors": 4, "memoryGiB": 6 },
  "keepLogsDays": 14,
  "bridge": false
}
```

The service reads them when it starts. After a change, `kirokiu service stop`: the next command starts it again, and no run is lost.

### The older queue
`"bridge": true` is only for computers where some projects still use the older queue, whose lock files are in `heavy-test-slots` in the temporary folder. Kirokiu then takes those files too, so that neither side starts more than both allow together. Until you turn it off, no more runs go at once than the older queue has places: one for every 4 processors and 6 GiB, and at least one.

- **The service's temporary folder counts,** which is that of the command that started it. `service.log` names the folder and the number of places. Older scripts with another `TEMP` or `TMPDIR` aren't seen.
- **If the files can't be used,** runs wait for 30 s and say why. Then they go on without the files, still never more than there are places, and `service.log` says so.
- **Turned on while runs go on,** those get files as far as there are any, and nothing new starts until there is room. **Turned off,** the files stay until the runs that have them end.

## The service
The first command that needs it starts it, for this user alone. It listens only on 127.0.0.1, and only programs that can read `service.json` can talk to it. `kirokiu service status` shows whether it runs, `kirokiu service stop` ends it without touching the runs, and `service.log` says what went wrong.

## Working on it
`bun install`, then `bun run check` for the typecheck and all tests. Each command is one file in `src/commands/`.

## License
[MIT](LICENSE)
