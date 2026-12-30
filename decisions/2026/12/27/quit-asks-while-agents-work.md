Partially superseded on 2026-12-30 by `decisions/2026/12/30/a-restart-names-the-commands-it-cuts.md`. A quit that waits also waits for background commands, and one chat with only a service running asks nothing.

Partially superseded on 2026-12-27 by `decisions/2026/12/27/subagents-go-on-after-a-restart.md`. A quit that waits no longer waits for whole subagents, and Quit Now loses none.

# Quitting asks while agents work, and can wait for them

Supersedes the dialog and its setting in `decisions/2026/06/03/quit-confirmation-before-quit-gate.md`; the single
`before-quit` gate and the window that pulls a pending dialog stay.

## Context

Cmd+Q cut off every working agent, and the dialog it showed (off for many) only said that tmux keeps running. Turns now
go on after a quit (`quit-turns-go-on.md`), but a step cut in half costs a check and sometimes a repeat. An update
already waits for agents and pauses them (`restart-waits-for-dev3-agent-work.md`, `manual-restart-parks-agents.md`).

## Decision

- Nothing works: quit at once, no dialog. A dev3 Agent chat or a terminal agent works: a dialog names the chats, counts
  their subagents and background commands, and says that terminal agents live on (tmux and native sessions both do).
- "Quit When Steps Finish" is the restart gate with source `quit`: the same pause, the same waits for typing and unsent
  text, no second mechanism. Between a quit and a restart that waits, the person's newest choice counts.
- "Quit Now" goes at once. A chat already paused still goes on from its exact step (`commitPaused`).
- While it waits, a chip in the update chip's place says so and offers both ways out. Never two chips.
- The setting and "Don't show again" are gone: the dialog appears only when there is something to decide. So is the
  countdown that quit by itself: with agents at work, no answer must not end their steps.
- A second Cmd+Q with the dialog open changes nothing: a double press or key repeat must not cut work. While a quit
  waits it opens the dialog with "Quit Now". An update already restarting: quit at once.
- A window that does not show the dialog in 15 s means quit. Repeats do not extend that, and counting has 2 s.
- Logout, restart, shutdown: no dialog. Electrobun answers every quit request with "cancel" and quits by itself, which
  stops a macOS logout. `dev3-session-end.m` answers "later" when the Apple event names the session's end, chats get
  3 s to end their step, dev3 cleans up and ends itself directly (`Utils.quit()` would wait 5 s more for an event loop
  macOS holds), and after 12 s the shim ends the process. Measured on a desktop build: 3.1 s. SIGTERM (Linux, `kill`) quits at once.

## Risks

- A quit can wait long for a subagent. The dialog says so, and "Quit Now" is always there.
- Unsent text was lost by a quit. Since `unsent-text-on-disk.md` it is kept, and the dialog warns only about text that
  could not be saved.
- Windows gets no notice of a session's end; the turns go on after the next start as after a kill.

## Alternatives considered

- Second Cmd+Q quits: fast, but a key repeat would end what the dialog protects.
- Ask only for dev3 Agent chats: the user wants to see that agents work, terminal ones included.
- Always wait without asking: a user who quits wants to know why the app is still there.
