Superseded on 2026-12-31 by `decisions/2026/12/31/competing-permission-hooks.md`: a decision closes the prompt only after every handler ends. Claude can apply an early allow despite a later denial.

# Answer another task's permission prompt through its own hook

## Context

A user who works in a dev3 Agent chat had to open each task whose terminal agent stopped on a permission prompt. dev3
could already type into a terminal, but a typed key lands in whatever is on screen by then.

Measured on Claude Code 2.1.358 with a fake model endpoint:

- A `PermissionRequest` hook that prints a decision closes the prompt. A hook that prints nothing changes nothing.
- The main agent and a foreground subagent keep their terminal menu while the hook waits. A **background** subagent
  shows no menu until the hook ends, and the event does not say which kind of subagent it is.
- When the hook's timeout passes, Claude stops it and the menu still accepts an answer.
- The payload carries neither the warning text of the menu nor a `tool_use_id`.
- Approvals raised because Auto mode's own check is unavailable fire only `Notification`.
- In `claude -p` a waiting hook hangs the run.
- After a denial with `interrupt: true` Claude reports no end of the call, and no `SubagentStop` for the subagent.
- "Yes" in the terminal does not end the hook; its process stays until its own end.

## Decision

A second hook, `dev3 hook claude-permission-wait`, runs beside the status hook and holds one socket request open. The
user's click travels back down that connection and the hook prints it. The request is the connection, so a late click
finds nothing to answer.

- The answer is a window RPC only. The CLI socket has no command for it, and the chat's agent passes task references
  and nothing else: the card's text comes from the hook payload.
- "Always allow" choices are left out. They stay in the terminal, and the card says so.
- A subagent's request waits 10 minutes, then the hook leaves and the menu appears. It also leaves when the user opens
  that task. The main agent's request waits for almost the hook's 24-hour limit, beside its visible menu.
- When dev3 closes, the hook looks for it for 30 seconds if the menu is hidden and for 10 minutes if it is visible,
  then registers again under the same id.
- The menu is copied from the terminal as extra, read-only text, whole, because the command in it is the agent's own
  text and could imitate a warning. It never matches or answers a request. When it cannot be read, the card says so.
- A finished call is matched to its request by a digest of its input. After a denial dev3 itself ends the agent's wait
  on the board and in the message hold.

## Risks

- A hidden menu looks like a working agent to someone who sits at that terminal. The task's status says Has Questions,
  and opening the task in dev3 brings the menu back.
- One idle `dev3` process lives per waiting request.
- A new Claude version may change what the hook's answer does. The hook then prints nothing useful and the menu decides.

## Alternatives considered

- **Type the key into the terminal**: the menu can change between the check and the key, and a hidden menu takes no key.
- **Answer from the existing status hook**: it has a 5-second limit and must stay fast.
- **An Agent SDK `canUseTool` callback**: it needs a session dev3 starts, not the user's terminal.
