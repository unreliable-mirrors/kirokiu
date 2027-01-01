# kirokiu

One queue for all the heavy work that coding agents start on a computer.

Several agents in several projects each run their test suites, and together they use up the processor and the memory: tests pass their time limits, and agents get stuck. With kirokiu every heavy command asks for a turn. Kirokiu learns what each one costs, runs as many at once as really fit, and shows it all on a local dashboard.

**Status: planned, nothing to install yet.** The design is in [kirokiu-docs](https://github.com/unreliable-mirrors/kirokiu-docs), and the work is in the [issues](https://github.com/unreliable-mirrors/kirokiu/issues).

```sh
kirokiu run test -- bun run test     # waits for its turn, then runs
kirokiu queue                        # who runs, who waits, and why
kirokiu tail 42                      # follow any run
kirokiu open                         # the dashboard
```

- **For Windows, macOS and Linux,** on [Bun](https://bun.sh).
- **Everything stays on your computer.** No account, no telemetry.
- [The rules for agents](SOP.md) are one page, the same for every project.

## License
[MIT](LICENSE)
