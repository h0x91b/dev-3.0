Extended on 2026-12-22 by `decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`: the 45 s cap does not open a launch while Option is held (until its 9 min bound from arrival); after an Option hold of 3 s or more is released (the host's included), the full 15 s window applies from the release, whatever the short pause or the cap says, and the launch at the head of the queue opens 9 min after it arrived whatever key is held (the absolute bound; a viewer or another dialog on screen still keeps it off, and a launch that was never shown stays held in the heartbeat whatever its age).

Extended on 2026-12-21 by `decisions/2026/12/18/held-key-counts-as-activity.md`: a key held down counts as input in both steps, so a launch opens under a held key only at the 45 s cap (except Option, see the 2026-12-22 note).

# Bound the quiet wait of agent launch dialogs

## Context
On 2026-12-20 a coordinator's `dev3 task move --task seq:3041 --status in-progress` blocked for 1m58s. The app log shows the request at 23:38:04, "Auto-approval waits — a client holds the dialog off screen" at its 30 s deadline, and "Countdown restarted when the dialog reached the screen" only at 23:39:52; the user answered 3 s later. About 25 such waits that day, several 50-80 s past the deadline.

## Investigation
Exactly one renderer beat into that app process (`renderer heartbeat started`, client `ri7g7ruv`), so no second window or remote tab held it. Between request and display the log has no viewer RPC, only the open task's `checkDevServer` poll; the user was reading and working in the harness conversation. That leaves the input gate of `decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md`: the dialog waits for 15 s with no key or click, and an engaged user (composing, expanding tool calls, selecting text) does not stop for 15 s. Its own Risks section predicted this; nothing bounded the wait but the CLI's 10 minutes.

## Decision
- `useUnsolicitedDialogTurn(..., { boundedWait })` (`src/mainview/unsolicited-dialog-turn.ts`, `msUntilTurn`): the full 15 s quiet for the first 15 s of waiting, then a 2 s pause is enough, and at 45 s it takes the turn whatever the user does (`LAUNCH_DIALOG_SHORT_PAUSE_MS`, `LAUNCH_DIALOG_MAX_WAIT_MS` in `src/shared/agent-approval.ts`). The keyboard guard (700 ms quiet arming, a character typed at a button disarms it) still keeps blind keys from answering.
- Only launch requests use it: the App launch queue when its head is not a secret, and an all-launch `AgentBatchRequestHost` batch. A launch destroys nothing and approves itself anyway; secrets and complete/cancel/reset keep the strict rule.
- The auto-approval guard is unchanged in intent: `agentRequestsHeldForInput` reports a launch held only while its own bounded gate would still hold it, and the display re-arms the full countdown as before. A full-screen viewer still holds every turn (the dialog would draw below it); the wait restarts when a held id comes back.
- The CLI's 3 s hint states the bounded rule.

## Risks
A fast typist who never pauses for 2 s gets the launch dialog at 45 s mid-typing; the guard swallows keys until 700 ms of silence, so a few typed characters can be lost. Under a viewer a launch still waits until it closes; the CLI says so.

## Alternatives considered
Auto-approving after a maximum hold: it would launch a task nobody saw, which the hold exists to prevent. A shorter quiet window for every unsolicited dialog: destructive asks would then open in the middle of terminal work, where Tab+Enter can answer them. A non-modal "request waiting" toast: a second signal for the same request, and still nothing makes the user open it.
