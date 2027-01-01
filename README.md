# kirokiu

One queue for all the heavy work that coding agents start on a computer.

Several agents in several projects each run their test suites, and together they use up the processor and the memory: tests pass their time limits, and agents get stuck. With kirokiu every heavy command asks for a turn. Kirokiu learns what each one costs, runs as many at once as really fit, and shows it all on a local dashboard.

**Status: it can be installed, but it runs nothing yet.** Only `kirokiu sop`, `--version` and the help work; every other command says that it doesn't exist yet, and fails. The design is in [kirokiu-docs](https://github.com/unreliable-mirrors/kirokiu-docs), and the work is in the [issues](https://github.com/unreliable-mirrors/kirokiu/issues).

```sh
bun install -g github:unreliable-mirrors/kirokiu    # needs Bun 1.5 or newer
```

What it will do:

```sh
kirokiu run test -- bun run test     # waits for its turn, then runs
kirokiu queue                        # who runs, who waits, and why
kirokiu tail 42                      # follow any run
kirokiu open                         # the dashboard
```

- **For Windows, macOS and Linux,** on [Bun](https://bun.sh).
- **Everything stays on your computer.** No account, no telemetry.
- [The rules for agents](SOP.md) are one page, the same for every project.

## Settings
Everything that kirokiu keeps is in `~/.kirokiu/`, or in the folder that `KIROKIU_HOME` names. Settings go in `config.json` there. All are optional, and these are the defaults (nothing uses them yet):

```json
{
  "port": 4664,
  "memoryToSpareGiB": 2,
  "ordinaryPlace": { "processors": 4, "memoryGiB": 6 },
  "keepLogsDays": 14,
  "bridge": false
}
```

## Working on it
`bun install`, then `bun run check` for the typecheck and all tests. Each command is one file in `src/commands/`.

## License
[MIT](LICENSE)
