# The first start is three steps, not an explanation

## Context

A new install said "Add a repository" to people who have none. From the first launch to a first result took 18 actions, and Git, a sign-in and a launch dialog came before any work. dev3 is for everybody who works with AI, not only programmers.

## Decision

The dashboard shows three steps until a first job runs: connect your AI, pick a folder, say what you want. Start adds the folder, opens its coordinator and runs the job below it (`2026/12/27/a-job-card-instead-of-a-woken-coordinator.md`).

- **Who sees it** (`src/bun/first-start.ts`): nobody ever added a project, a removed one included, and no board holds a task. A list dev3 cannot read counts as work: a broken file must not look like a new install. Skip is remembered (`firstStartSkipped`), and the old strip then offers the way back.
- **Nothing is added before Start.** Picking a folder only looks at it. After a failed Start the screen stays, although the folder is already there, and the words stay with it.
- **dev3 decides about Git.** A repository with a commit gets worktrees. Any other folder is used as it is, with the git workflow off.
- **Such a folder asks before changes** (`Project.askBeforeChanges`): dev3 keeps no older version there, so the "Never ask" default could overwrite the only copy. It holds for later starts from a dialog too, and for the coordinator, which works in the same folder. Folders added elsewhere are not touched.
- **The coordinator starts the next job with `start_job`**, a tool that asks nothing: in "Ask" a `dev3 task create` in bash would show a newcomer a command line. dev3 starts it only with words the user wrote in the message being answered, one job once, and only in such a folder, so the job itself asks before each change. A list of allowed `dev3` commands was rejected: a shell line can carry anything beside them.
- **Three sample files** (`makeSampleFolder`) go into a new folder in the home folder, not under `~/.dev3.0`: the result is a file the user must be able to find, and `Documents` would bring a macOS permission question. dev3 never writes into a folder that is already there.
- **One finished example** stands behind "No AI plan yet?", for somebody who would otherwise pay before seeing anything. It shows the sample files by the same texts, and says that it is an example. One, not five: each has to stay true in four languages.
- **"What do you mostly work on?"** comes once, under the first result, and never holds anything up. The answer is its own field of the user profile (`work`), not a topic with a level: it is what somebody does, not how well they know it. Only the first start marks it as due (`askWork`), so nobody else is asked.
- **The home folder and anything above it are refused**: "these very files" would be everything the user has.
- **The sign-in opens on the chosen company and closes by itself**, and the notices stand as they are. "Fix the key" on a failed job's card uses the same way in.
- **"See how it was done" opens inside the card.** A finished job's own chat cannot be opened, so a link there led to an empty task card.
- **Telemetry**: one event, `first_start`, with a fixed word for the step. No folder, file or word of the job.

## Risks

- A user with only a terminal agent (Claude Code, Codex) gets a plain task in its terminal, not a coordinator: a coordinator needs a dev3 Agent account. The screen then does not promise that files are asked about.
- The quote proves that the user wrote to the coordinator, not that the job says what they meant. The job's full text opens its own chat, and nothing is written before they allow it.
- What the user wrote is kept in memory for a turn that goes on after a failure. After a restart in between, `start_job` refuses and the coordinator asks.

## Alternatives considered

- **Say it first** (one text box, dev3 asks for the rest): the user writes the job, then learns he may have to pay.
- **A finished job first** (recorded examples): the longest way, with examples to keep true in four languages.
- **Asking "What do you do?" first**: one more decision that gives nothing back at that moment.
