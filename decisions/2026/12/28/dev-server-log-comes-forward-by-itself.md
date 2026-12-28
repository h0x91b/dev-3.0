# A dev server's log comes to the front of the dock by itself

## Context

A dev3 Agent task runs its dev servers headless (`2026/12/12/dev3-task-runs.md`), and their output sat behind an Output tab. The user did not find it, and turned down a "Show output" action in the Dev Server list as the answer: a running server's log has to be on screen by default, with a way to hide it. Of three prototypes he chose the dock tab in front of Session and Context.

## Decision

- `src/mainview/task-panels/task-runs.ts` watches the runs of the task on screen (one poll, 1.5 s) and brings Output forward when a server starts or fails, whoever started it.
- The user's choice is kept per task in `localStorage` (`dev3-task-log-view`): another tab picked by hand holds until the next start or failure; Hide holds through starts too, until a failure or until the user opens Output. A restart of a running server is not a start: the run record says `restarted`.
- It never opens a hidden dock or a closed drawer, never covers a panel the focus is in, and never swaps a log being read. A dot on the Output tab, and on the Show rail while the dock is away, says that a server runs (green) or failed (red). While there is one, the tab has no ✕, or nothing would carry the dot.
- The dock is 640 px wide while Output is in front and 400 px otherwise, unless the user sized it.
- The log is read from a cursor (the run's start and a byte offset), at most 64 KB a read, twice a second, and the next read waits for the last one. A flood skips to the newest output, 16 KB a read, and the panel says so: laying out more stalled the page for 70 ms twice a second. Old text leaves the page while it follows the end; what is on screen is never rendered again.

## Risks

- Reads are still a poll, not a push: a new line takes up to about half a second plus the log writer.
- The log writer still rewrites the file when it passes 32 MB; a reader past its end starts from the new tail.
- The log file is plain text. Its colours come from a second file: `dev-server-log-colours-in-a-second-file.md`.

## Alternatives considered

- **A strip under the chat.** Recommended, because Session and Context stay visible and it works without a dock; the user preferred the dock.
- **A separate pane beside the chat.** It takes the dock's place below about 1900 px.
- **Pushing output over the message channel.** Lower latency, but it needs backpressure for a flood; a pull with a size limit has it for free.
