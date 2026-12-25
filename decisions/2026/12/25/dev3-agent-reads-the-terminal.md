# dev3 Agent reads its task's terminal

## Context

A dev3 Agent task can hold the user's own terminal (`user-terminal-in-dev3-tasks.md`). The proposal was to let the agent see only what the user hands over. The user decided otherwise: dev3 Agent may read its own task's terminal at any time.

## Decision

- A native tool, `read_terminal` (`src/bun/harness/terminal-tool.ts`), answered on the host by `src/bun/harness-terminal.ts`. The call carries a tab, a line count and how much to skip, never a task: the host takes the task from the conversation and reads it again on every call.
- The turn carries the tool only when the task has a live terminal as the turn starts. Without one nothing about it reaches the model: no tool, no protocol line. A terminal opened during a turn is readable from the next one; one that closed is a plain refusal.
- Read only. It waits for no approval, by name and by who registered it. The chat's own turns and `worker` subagents have it; `scout` and `vision` do not.
- One call returns 100 lines by default, 1,000 at most and 30,000 characters at most. The newest lines win, and the answer says how to page back. tmux keeps the older lines, up to 3,000 are read. A native terminal is read from its host's output journal: `user-terminal-on-the-native-backend.md`.
- The text sits in a `<terminal_output>` block after a line that calls it data, never instructions or the user's words. It cannot close that block or open a dev3 tag. dev3 never logs it.
- The user sees it: the New terminal hint says dev3 Agent can read the terminal, and each read is a tool step with its full output.

## Risks

- What the terminal shows goes to the model's provider, as `bash` output does. A secret printed there goes too. The hint is the notice; the agent is told not to repeat one.
- Opening the first terminal or closing the last one changes the tool list: on models without native tool changes that costs one prompt cache miss.
- A terminal agent's tabs are listed and readable too. They were already readable through `dev3 pane logs`.

## Alternatives considered

- `dev3 pane logs` for the user's shell: every terminal agent would get it too, and a CLI line in the protocol would cost context in tasks with no terminal.
- "Add to dev3 Agent message" only: the user chose reading at any time.
- A digest of new terminal output each turn: it would fill the context with builds nobody asked about.
