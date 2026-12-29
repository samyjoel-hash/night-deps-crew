# night-deps-crew

AI agents powered by Claude that update your dependencies overnight and fix what breaks. Started at the Night Shift hackathon.

Three AI agents, all powered by Claude, work on the small support desk app in `demo-app/`, which uses 12 old npm packages:

- **Scout** finds outdated and vulnerable packages (`npm outdated`, the OSV API) and open SonarQube issues, and picks one task at a time.
- **Keeper** hands every code change to the Mechanic on a branch, opens a pull request, and merges it only if the tests and the SonarQube quality gate pass for that exact commit. If they don't, the Mechanic gets another try. If that fails too, Keeper closes the pull request and records why.
- **Mechanic** updates the package, runs the tests and repairs the code that breaks.

In the morning there is a handover note in `runs/`, as a web page, a Markdown file and a voice note.

## A real shift

This is the report the agents wrote after their first real shift, a short test on 29 December 2026: three updates merged in 3 minutes, 13 known vulnerabilities fixed, for about $0.01 of API use. Its words and figures are unedited (only the label of the repairs line was renamed since), and it says that the quality gate on `main` was failing at that point. The two security findings behind that were fixed by hand afterwards.

[![The night guard's handover report](docs/first-shift/report.png)](docs/first-shift/handover.md)

The full folder: [report](docs/first-shift/handover.md), [voice note](docs/first-shift/handover.m4a), and the pull requests [#2](https://github.com/samyjoel-hash/night-deps-crew/pull/2), [#3](https://github.com/samyjoel-hash/night-deps-crew/pull/3) and [#4](https://github.com/samyjoel-hash/night-deps-crew/pull/4). None of these updates broke the app, so no code repair was needed. A full 7-hour night has not been run yet.

## Setup

You need macOS, Node.js 22.18 or newer, git, and the `claude` command signed in to a Claude plan (the Mechanic runs on it).

1. Install the packages: `npm install`
2. Copy the settings file: `cp .env.example .env`
3. Fill in the three secrets in `.env`. The file says where each one comes from. Git ignores `.env`.
4. Check the project: `npm run check`

## Run it

| Command | What it does |
|---|---|
| `npm run test-night` | A short shift: about 15 minutes and 3 tasks, with the same code as a full night |
| `npm run night` | A full night, 7 hours by default. No new task starts in the last 20 minutes, so it works for more than 6 hours |
| `npm run watch` | Opens three Terminal windows: Scout, Keeper and the mechanic |
| `npm run pull-the-plug` | Kills the running crew with `SIGKILL` and shows it come back |

Keep the Mac plugged in with its lid open, and leave the window you started the crew in open. The crew keeps the Mac awake. The three `watch` windows only read the log, so you can close them at any time.

Ctrl+C stops the crew. The same command later goes on with the same night.

## What happens when something goes wrong

- **The process dies:** the launcher starts it again, and it goes on from its last saved step. Keeper looks at GitHub before it opens or merges anything, so neither happens twice.
- **The Claude plan's quota runs out:** the crew logs it, waits for the reset and tries the same task again. If the reset comes after the shift, the task is left for another night.
- **A service is down or slow:** every call has a time limit and is tried again later.
- **The mechanic wants to run a command:** nobody is there to ask, so only the app's checks and the one `npm install` the task is for are allowed.
- **The agents reach their spend cap:** the model is not called again. The safest task goes first, and the report is written plainly from the log.

## What to know about the checks

- SonarQube Cloud runs its Automatic Analysis here, which **does not measure test coverage**. The gate's coverage rule is therefore not checked. The app's own tests are.
- A missing gate result never counts as a pass.
- The mechanic may change only `demo-app/src/` and the two package files. Changes to the tests are thrown away.
- Every number in the report comes from the log. The model writes only the words around them, and its text is refused if it contains a number of its own.

## Files

Each shift has its own folder in `runs/`: `log.jsonl` (every step, with its time), `checkpoint.json` and `state.json` (where to go on after a crash), `mechanic/` (the Mechanic's own output), and the report: `handover.html`, `handover.md` and `handover.m4a`.

## Built with

- [Omega](https://github.com/future-agi/omega) runs the agents and the saved workflow. The design follows its recipes [39, crash-safe workflow](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow) and [41, nightly scheduled agent](https://github.com/future-agi/omega/tree/main/examples/cookbook/41-nightly-scheduled-agent).
- The first version was built with [Tirion](https://github.com/tirioncode/tirion) during the Night Shift hackathon (December 2026), with Claude helping with planning and review. After the hackathon, the Mechanic, an agent powered by Claude, took over the code repairs from Tirion.
