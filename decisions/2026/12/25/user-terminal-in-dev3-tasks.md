# The user's own terminal in a dev3 task

> Since 2026-12-29 a task whose dev3 chat took over from a terminal agent has it too: `decisions/2026/12/29/no-tab-row-for-one-chat.md`.

## Context

A dev3 Agent task had a terminal only while a terminal agent that joined it ran there. A user who wanted to try what the chat wrote had to open another app. The mockups compared a header button, a tab row that is always visible, and a terminal in the side dock; the user chose the button.

## Decision

- **New terminal** in the task header (Task actions on a phone) calls `openUserTerminal` (`src/bun/rpc-handlers/tmux-pty/dev3-terminal.ts`): it opens the task's tmux session with a plain shell, or one more window of a live one. The row's `+` takes the same path.
- `Task.userTerminal` (`{ backend, openedAt }`, additive) records it. `hasExternalAgents` keeps its meaning, an agent joined, and stays the gate for messages, `dev3 pane`, senders and authority. `hasDev3Terminal` (an agent or the user) decides only what is shown, reattached and cleared.
- The shell's environment is `userShellEnv` (`src/bun/harness-task-env.ts`): the task's environment without the agent's PATH, which carries a guard over `pkill` and `killall`, and without `DEV3_AGENT_PROOF`. It goes on the tmux session, so later windows and splits have it too. Foreign code's own env stays ignored.
- An agent that joins a session holding only the user's shell opens in a window of its own instead of splitting it.
- When the last agent exits and panes are left, the session is the user's terminal from then on. Before, its tab disappeared while the shell ran on.
- Closing the tab, hibernating, completing, cancelling and resetting name what still runs there (`src/bun/dev3-terminal-commands.ts`). The commands travel on `UnsavedWork`, so every dialog that lists what would be lost shows them.
- The header's pane buttons follow the tab: `TaskPaneControls` shows on a dev3 task only while its terminal is in front (`useDev3TaskTerminal().selected`). The first version left them out, so splitting worked only by keyboard.
- The first version was tmux only. The native backend and Windows followed: `user-terminal-on-the-native-backend.md`.

## Risks

- `&` jobs are not seen, as in the Repo terminal's check.
- A computer restart leaves `userTerminal` set until the task is opened; `getPtyUrl` then clears it. Nothing else reads it meanwhile.
- The project's env values sit on the tmux session and in the client's arguments, as they do for the Repo terminal.
- The renderer remembers which terminal it saw end by its pane ids and opening time. A restarted tmux reuses pane ids, so the mark is dropped once the task record shows no terminal.

## Alternatives considered

- Widening `hasExternalAgents`: a shell would then receive messages and count as a pane agents may address.
- A fake pane entry in `sessionState.panes`: resume, hand-off and the agent badges all read that list.
- Deriving the tab from the live session alone: the board has no cheap way to ask, and a task record is what already reaches every window.
