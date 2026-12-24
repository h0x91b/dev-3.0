# A peer message reaches Claude outside every tool result

## Context

A coordinator's message to a working Claude was refused: the agent said that a message inside a tool result was not from its user, and went on for half an hour. It was right to be careful. The sender had been told that Claude "reads it at its next step".

## Investigation

`scripts/probe-claude-peer-channel.py` runs the installed Claude with dev3's mod against a fake API and records each request (Claude 2.1.352 and 2.1.358, on a machine whose managed settings have a PostToolUse hook). What a message sent during a tool call becomes:

| Channel | In the request |
|---|---|
| `$.prompt.submit({ wait: false })`, with or without `asUser` | text at the end of the last `tool_result`, after the command's own output |
| `$.session.append` | the same here, although its docs promise a system message |
| `$.prompt.submit({ text })` | a `role: user` message, once the turn has ended |
| context returned by a `tool.call` hook, or a PostToolUse settings hook | a `role: system` message after the tool results |
| context returned by `classic.PostToolUse` / `classic.PostToolBatch` in a mod | never sent; the reason was not looked into |

A file that a command prints can copy the first form line by line. Nothing it prints can become a message of its own.

On Opus 4.7, Opus 4.6, Sonnet 4.6 and Haiku 4.5 even hook context lands inside the tool result.

A mod cannot add to the system prompt here: Claude's built-in security module bypassed our `prompt.compose` hook.

## Decision

- **During a turn** the mod (`src/shared/claude-mod.ts`) keeps the message and returns it as `context` from its `tool.call` hook, main conversation only. **When Claude is idle** it submits the text as a turn of its own.
- **Models**: `CLAUDE_SYSTEM_CONTEXT_MODELS` lists those measured to show hook context as a system message. On any other model the message waits for the end of the turn. To add a model, run the probe on it first.
- **Read** is reported when the next request starts and the conversation holds the message, looked up by its id. Not when the hook returns.
- **Nothing lost, nothing twice.** A message Claude did not keep goes back to the front of the line. One it kept but whose turn ended first gets a short prompt that points to it, not the text again. Esc leaves waiting messages in place until the person goes on. `/clear` and exit report them: `refused` when Claude never had it, `failed` (unconfirmed, do not send again) when it may sit in the old conversation.
- **Order**: one line, one submit at a time. While a submit is on its way, no hook hands out a newer message.
- **The rule for the model** (`CLAUDE_MESSAGE_RULE`) is in the protocol file only of launches that have the mod (`withClaudeMessageRule`). Without the mod dev3 types its messages, and they arrive as prompts: the rule would call them fake.
- **The user's own click** (`offer_task_message`, origin `user`) takes the same way and the same line. During a turn it arrives in a `<dev3-user-message>` that only the mod writes; the same tag in another agent's text is escaped. In a turn of its own it stays the user's prompt (`asUser`) and never shares one with an agent's message. `queued` and `started` say whether the message joins the running turn, so the card can tell "after the current step" from "when the turn ends", and then "read".
- **Other senders of the user's words stay on the terminal path.** Text typed during a tool call becomes a text block of its own in the user message, right behind the tool result, so review comments and "Send now" already arrive after the current step. A message scheduled by the clock first waits up to 60 seconds for a quiet pane, to keep out of the user's draft.
- **The sender** is told when the message arrives and that this does not confirm that the agent acts on it.
- `atNextStep` is gone from the inbox. A session that still runs the old mod therefore gets messages when its turn ends: slower, but as a message of its own.

## Risks

- No live model has been tried. The probe shows what is sent, not how a model reacts.
- Auto mode's permission classifier was not measured. Anthropic's docs say that its own requests see "user messages, your CLAUDE.md content, and tool calls". Claude's types say that a row a mod appends, which is placed like hook context, "is never the person's words, even when it quotes them". So a permission that arrives during a turn may not count, also from the user's click. As a turn of its own the click still arrives as the user's prompt.
- A long single tool call, or a long turn on an unlisted model, delays the message until it ends.
- The model is the one of the turn's last request. If Claude falls back to an unlisted model right after a hook took a message, that one can still land in a tool result.
- Providers other than the Anthropic API were not measured. Bedrock and dated Vertex ids do not match the list, so they wait.
- If Claude loses the mod's worker during a session, messages held in it are gone; dev3 then shows them as waiting until that Claude ends.
- Codex, pi and omp get typed text as a separate user message, measured the same way. opencode, Gemini, Copilot, Cursor and agy were not measured.

## Alternatives considered

- **Tell agents to trust dev3 envelopes in tool results.** Rejected: any file could then give orders.
- **`asUser`.** Rejected: still inside the tool result, and it claims to be the person.
- **The PostToolUse settings hook** (`decisions/2026/11/05/hook-mailbox-for-busy-claude-agents.md`). Same place in the request, but capped at 10,000 characters, tmux only, silent after a failed tool, and it cannot see the model or the next request.
- **Always wait for the end of the turn.** Rejected for listed models: an instruction to stop would arrive after the work.
