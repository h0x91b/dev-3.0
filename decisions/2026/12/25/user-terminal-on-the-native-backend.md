# The user's terminal beside dev3 Agent on the native backend

## Context

`user-terminal-in-dev3-tasks.md` opened the terminal in tmux only. Windows has only the native backend. A dev3 task is never stamped with a backend (`newTaskTerminalBackend` skips it), so on Windows it reads as a tmux task.

## Decision

- `Task.userTerminal.backend` says where the open terminal lives. `openTerminalBackend` (`src/bun/task-terminal-backend.ts`) reads it, falls back to native on a Windows host and to the task's own field elsewhere. Only code about the task's terminal asks it; everything else keeps `taskTerminalBackendIdentity`.
- No stored data changes: the field shipped with the first version.
- The native terminal is one tab, because the backend has no windows. **New terminal** on a live one opens a split. Closing the tab ends every split, after naming what still runs there.
- `+ Agent` stays unavailable there, as before.
- `read_terminal` replays the pane's output journal (256 KB on disk, kept by every native host) through Ghostty at the moment of the call (`nativeTaskPaneText`). 4,000 lines took 45 ms. The parser uses the WASM embedded in the package's own bundle, since a packaged app has no `node_modules`.

## Risks

- Windows was not run. What runs there is the code checked on macOS with a task on the native backend, plus the parts terminal tasks already use on Windows.
- Windows has no `ps`, so dev3 cannot name what runs in the terminal. Its dialogs say so and always ask.
- The journal is a tail: a program that repaints a lot leaves less history, and lines written before a resize wrap at the new width.

## Alternatives considered

- Stamping `terminalBackend` on the dev3 task: messages, panes, resume and hand-off all branch on it for terminal agents.
- Turning on the native host's screen capture: it writes the screen to disk all the time, for every read nobody asks for (`decisions/2026/08/04/read-only-pane-capture-seam.md` left that undecided).
- Leaving `read_terminal` out on native: the New terminal hint would be false there.
