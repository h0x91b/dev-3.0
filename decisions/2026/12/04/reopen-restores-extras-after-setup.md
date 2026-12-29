# Reopen restores the saved extra agents once setup is over

> Superseded in part on 2026-12-29 by `decisions/2026/12/29/closed-agent-panes-stay-closed.md`: an extra with a saved conversation id is not dropped when it cannot be restored (agent deleted, CLI cannot resume, conversation not found); it stays parked.

## Context

`task.agentId` names the card's agent, which is the last extra agent spawned into the task, so reopening a task on it brought back the wrong agent and none of the others. With a project setup script the launch also opens a setup pane, and an extra agent split beside that open pane breaks the column layout.

## Investigation

Pane ids are not known ahead of a launch and pane titles are user-mutable, so neither can tell the setup wrapper from the agent. A restore started at once beside the setup pane was QA-verified to lay the window out side by side instead of in the agent column.

## Decision

Restore follows what the user actually ran, not a role flag or the card: on reopen every agent open when the task closed comes back on its own agent, preset, account and conversation. A pane's role (main or extra) only orders the launch; the main pane goes first so the extras can join its column. Like Resume Session, reopen does not bring column agents back, and the native backend restores only the main pane.

Reopen relaunches the main pane on its own saved agent, preset, account and conversation (`launchReopenedPty`, `src/bun/lifecycle/executor.ts`) and then restores every saved extra whose conversation is known by id (`restoreReopenedExtraPanes`, `src/bun/rpc-handlers/tmux-pty/resume.ts`). A saved main keeps its own agent over a launch or default agent. The shared-folder rules of `decisions/2026/12/01/claude-reopen-resumes-recorded-conversation.md` still hold through `resolveResumeTargets`: no orphan adoption in a folder the task does not own, and a fresh session id when a Claude main has no conversation of its own. A main whose agent was deleted starts fresh on the default agent with a badge. When the agent store is unreadable every saved pane is "unknown" (`savedAgentVerdict`), whatever its agent or none: the fallback list holds only the shipped builtins, without the user's agents, presets and overrides such as the OpenCode protocol. The main is parked behind a shell notice and every extra stays parked, never dropped or started fresh over its saved conversation, and Resume Session restores them once the store is fixed. A reopen with saved panes does not write the launch picker's agent onto the card (`launchTaskWithAgentChoice`), and a launch on a picked agent records the preset it resolved, never the card's. With a setup script the extras are restored in the background once the agent pane exists and the setup wrapper pane is gone. Panes are recognised by the generated script path inside tmux `pane_start_command` (`findSetupPanes`). In parallel mode a failed setup does not hold the extras back, because the main agent runs regardless.

The wait is fire-and-forget so a long setup does not hold the preparation. A module-level token map (`setup-restore-gate.ts`) cancels it when the session is relaunched or torn down, and a restore that was replaced closes the pane it opened and writes nothing. The wait is bounded: 10 minutes for either the setup pane or the agent pane to appear, 30 minutes overall, polling from 1 second backing off to 10 seconds. A failed poll is logged and retried within that cap.

Saved extras are parked (`parked: true`, `paneId: null`) from the launch's own persist write until they are restored, so pane-exit reconciliation neither drops nor adopts them. An extra that can never be restored by id (its agent was deleted or cannot resume, its conversation id is unknown, a Codex pane has no saved id or the reopen selection reports that nothing was recorded) is removed from the stored list instead, because a parked entry without a resumable id would make every `restart: "always"` refuse. A store that could not be read, or an ambiguous or mismatched account, is transient, so that entry stays parked. One badge tells the user when fewer extras came back and why, including on the native backend, which restores only the main pane.

## Risks

A setup script that keeps running in parallel mode holds the extras back until the 30-minute cap, then the badge points at Resume Session. After a failed parallel setup the extras are restored next to the wrapper pane that stays open for the retry offer, so the layout can differ from the usual column. An extra dropped as unresumable is gone for good.

## Alternatives considered

Restoring immediately was rejected for the broken layout above. Blocking the preparation on setup was rejected because it holds the board for the whole script. Matching panes by title was rejected because the user can rename them. Leaving parked entries out of the restart's all-or-nothing check was rejected because it would keep entries nobody can ever restore.
