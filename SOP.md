# Heavy runs go through kirokiu

These rules are the same in every project. `kirokiu sop` prints them, in the version that is installed. A project adds only the list of its own heavy commands.

## What is heavy
- **Heavy, so it asks for a turn:** a full test suite, slow tests, simulations, series of screenshots, packaging, measurements, and anything else that loads the computer for more than about a minute.
- **Light, so it starts at once:** a typecheck, a build of a few seconds, one test file. Never wrap these.

## Running something heavy
- Use the project's own script if it has one: it asks for its turn by itself. Otherwise: `kirokiu run <name> -- <command>`.
- **Start it in the background.** It may wait long. Never stop a run because it waits, and never start it a second time.
- **The same name for the same work:** kirokiu learns from it how long the work takes and how much of the computer it needs. Put a variant in the name (`test:slow library`), never a date or a temporary path.
- `--long` if it may take more than 20 minutes. Long runs always leave room for an ordinary one.
- `--alone` only for measuring speed. Nothing else heavy runs meanwhile, and it goes first, so keep it to a few minutes.
- What a run starts is part of its turn, and doesn't wait again.
- On CI nothing waits.

## While it waits or runs
- `kirokiu queue` shows who runs, who waits and why, and when each is expected to start.
- `kirokiu tail <id>` follows the output of any run, and `kirokiu wait <id>` ends when it does, with its exit code.
- Before you report that something is stuck, look at these two.

## What agents never do
- Stop, move or hurry somebody else's run. Only a person does, on the dashboard.
- Run something heavy outside kirokiu. If kirokiu doesn't work, say so and stop: `kirokiu doctor` tells what is wrong.
- Delete kirokiu's files, or set `KIROKIU_RUN` by hand to avoid the queue.
