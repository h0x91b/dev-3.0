Superseded on 2026-12-31 by `decisions/2026/12/31/competing-permission-hooks.md`: when another permission hook is configured, waiting for a chat answer is opt-in.

# Codex permission prompts wait for a click while its own menu is hidden

## Context

`decisions/2026/12/24/answer-permission-prompts-through-the-hook.md` answers Claude's prompts through a hook that waits
for the user's click. Codex has the same hook event, but its terminal behaves the other way round.

## Investigation

Measured on Codex 0.177.1 with a fake model endpoint and a disposable home:

- While the hook runs, the terminal shows only "Running hooks". The menu comes about a second after the hook ends
  without an answer. When Codex's own timeout ends the hook, the menu comes with a "Hook failed" line.
- "Deny" is accepted and the turn goes on. "Deny" with `interrupt: true` is rejected and opens the menu.
- The hook also runs in `codex exec` and before an automatic reviewer, and its payload names neither.
- A finished call reports its input without the `description` that the request had.
- A subagent reports its parent's session id plus its own `agent_id`. The parent can finish its turn meanwhile.

## Decision

- The wait is `dev3 hook codex-permission-wait`, a second handler beside the status hook. It leaves after 10 minutes;
  Codex's limit is 11, so Codex never reports a failure. It also leaves when the user opens the task and 30 seconds
  after dev3 is gone.
- It waits only when the session's rollout says `originator: codex-tui` and the last turn's `approvals_reviewer: user`
  (`src/cli/codex-rollout.ts`). Anything else, unreadable files included, goes to the terminal at once.
- The button says "Deny", because the agent goes on.
- While a Codex request waits, other events of the task do not move its card out of Has Questions: nothing else shows
  that it waits.
- The socket method is `task.permissionWait` for both agents. A 1.69.0 hook that waits across the update asks for the
  old name, gets an error and leaves its request to the terminal.

## Risks

- Someone at a terminal outside dev3 sees "Running hooks" for up to 10 minutes. Esc stops the turn as usual.
- `codex exec resume` of a session that began in the terminal keeps `codex-tui`, so it can wait 10 minutes.
- The rollout is Codex's own file. A renamed field ends the feature, not the prompts.

## Alternatives considered

- **Show the card beside the menu**: Codex draws no menu while a permission hook runs.
- **Type the answer into the terminal**: a typed key lands in whatever is on screen by then.
- **A longer wait, as for Claude**: the hidden menu would look like a hung agent.
