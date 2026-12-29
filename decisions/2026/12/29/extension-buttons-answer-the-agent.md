# A button an extension draws can answer the agent

## Context
Extensions draw blocks, tool cards and panels in a dev3 chat, but a click in them could not reach the agent. The user wants a press to send at once, with the chat showing the text and which extension sent it. The words are written by an extension or by the agent that filled its block, so they must not pass as the user's.

## Decision
- **One action, `reply(text)`, in all three slots** (API 1.5.0), with `canReply` to disable a button and `mediaUrl(path)` for a file of the worktree. The page's part is `src/mainview/harness-slots/reply.tsx`.
- **It travels as traffic with an origin, never as `from: "user"`** (`buttonMessage` in `src/bun/harness/conversation.ts`). Everything that reads authority asks for the user's own message, so this one has none by construction, not by a check at each place. Its envelope is `<dev3-ai-message>` with `<from-extension>`, the tag that every reader already takes for "not the user".
- **It moves like a typed message:** into the running turn, or alone as the next turn ahead of a queue that a Stop holds.
- **The page checks the press, the host the rest.** The press is a trusted click or key press still being dispatched, used once. The host names the extension from its own record, and refuses someone else's code, a hibernated or finished task, a long text and more than 10 messages a minute. The same text within 5 seconds is the same press.

## Who reads a user message as the user's authority
| Place | What it does with a button's message |
|---|---|
| Approvals (`decide`) | Bound to the card's own call. An open batch holds the message back |
| `ask_user`, sheets, payment, secrets | Answered by their cards only; the message says it answers none |
| `start_job` and what the user "said" (`heardWords`) | Not heard: a coordinator cannot quote it as an order |
| Topics (`userMessages`, `handSteer`) | Not the user's words: no topic can quote them |
| Who leads the task (`noteLead`), so who gets its questions | Unchanged |
| The task's last word (`noteLastWord`) | Set to the user. It only takes from the agent: it may not close the task before the user saw the result |
| Withdrawing a waiting completion request; subagent accounts the user declined | Not touched |
| `--user-asked` on a completion | The agent's own claim, shown to the user in the dialog as before |
| Coordinator rules | They look for `<from-role>`, which the envelope never has; the text cannot close the envelope |
| Edit, take back, queue edit | Not offered: these put text into the message box |
| Jumps between own messages, words kept in a context cleanup, message counts | Not the user's words |
| How long a command may hold the turn (`userWaits`) | Counts as the user waiting |

## Risks
- An extension's code has the page's own rights and could forge a press or call the host itself. This guards against mistakes, not against malice, and the docs say so.
- A press is remembered in memory: after a restart of dev3 the same text may go twice within 5 seconds.

## Alternatives considered
- **A user message with a mark:** every reader of authority, now and later, would have to know the mark.
- **`navigator.userActivation.isActive`:** it lasts seconds after any click, so a timer could send. It is also spent by the first API that asks for it: dev3 goes fullscreen in a browser on the first press (`src/mainview/fullscreen.ts`), and that press was then refused. Only the sticky `hasBeenActive` is read.
- **A button component of dev3's:** safer to press, but the user asked for the extension's own drawing.
- **The text into the message box for the user to send:** the user chose to send at once.
