# kirokiu

One queue for all the heavy work that coding agents start on a computer.

Several agents in several projects each run their test suites, and together they use up the processor and the memory: tests pass their time limits, and agents get stuck. With kirokiu every heavy command asks for a turn. Kirokiu learns what each one costs, runs as many at once as really fit, and shows it all on a local dashboard.

**Status: `kirokiu run` works, and little else does.** It waits for its turn, runs the command and keeps its output. It learns what each sort of run costs, and `kirokiu stats` shows it. `kirokiu sop`, `kirokiu service`, `--version` and the help work too. The other commands say that they don't exist yet, and fail, so the queue can't be looked at yet, and there is no dashboard. The design is in [kirokiu-docs](https://github.com/unreliable-mirrors/kirokiu-docs), and the work is in the [issues](https://github.com/unreliable-mirrors/kirokiu/issues).

```sh
bun install -g github:unreliable-mirrors/kirokiu    # needs Bun 1.5 or newer
```

```sh
kirokiu run test -- bun run test     # waits for its turn, then runs
```

```sh
kirokiu stats                        # what each sort of run costs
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

## What a run costs
Runs with the same name in the same project are of the same sort. The project is the name of the git remote, or else of the folder. Kirokiu measures each run with everything that it starts, and expects of the next one of its sort:

- **Memory:** the highest peak of the last 10 runs, plus 10%.
- **Processors:** what three out of four of the last 10 stayed under, on average over the run.
- **Time:** the median of the last 10 that passed. With `--work N`, for each unit of work.
- **With fewer than 3 runs that passed,** at least 4 processors and 6 GiB, and 10 minutes if none has passed yet.

Failed runs count for memory and processors, and runs that were stopped only for memory, and both only if they needed more than those that passed. On Windows the peak is exact; on macOS and Linux one that lasts less than 2 seconds may be missed. Measuring takes less than 1% of one processor.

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
