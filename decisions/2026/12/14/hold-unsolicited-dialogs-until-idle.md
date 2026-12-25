# Hold unsolicited dialogs until the user is idle

Partly superseded on 2026-12-22 by `decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`: while a client is connected a launch never shown is not auto-approved at its deadline, and a launch never shown that every CLI caller has given up on is withdrawn. A shown dialog still waits for an answer, and a held launch can still self-approve after it was shown and its CLI stopped waiting.

Partly superseded on 2026-12-20 by `decisions/2026/12/20/bound-launch-dialog-quiet-wait.md`: a launch request waits for 15 s of quiet only during its first 15 s, then a 2 s pause is enough, and at 45 s it opens regardless, unless Option is held. Secrets and destructive asks keep the rule below.

Partly superseded on 2026-12-19 by `decisions/2026/12/19/hold-unsolicited-dialogs-under-full-screen-viewers.md`: a full-screen viewer also holds every new turn, queued launch ids stay held under it whatever the input clock says, and the lone merge-completion offer now waits for the viewer too.

Partly superseded on 2026-12-16 by `decisions/2026/12/16/stack-agent-requests-in-one-dialog.md`: agent confirms waiting at once share one dialog and one turn, so the next one shows in place without its own 15 s window. Launch/secret requests still wait their own.

Partly superseded on 2026-12-16 by `decisions/2026/12/16/answering-agent-requests-is-not-activity.md`: a key or click inside an agent's dialog no longer counts as input, so any queued request (launch and secret included) shows as soon as the previous one is answered. Input anywhere else still holds it.

Extended on 2026-12-18 by `decisions/2026/12/18/held-key-counts-as-activity.md`: a key held down counts as input until it is released, so "neither typed nor clicked for 15 s" also means no key held.

## Context
Agent approval modals (launch, resume/wake, hibernate, start-after, completion, cancel, reset, secrets) opened the moment the request arrived, taking focus mid-typing. The keyboard guard (`decisions/2026/10/16/dialog-keyboard-guard.md`) swallowed keys for 700 ms, so typed characters were lost, and after any pause a shell completion `Tab` moved focus from the safe button to Approve and the next `Enter` answered it: reproduced in a real browser, where Tab+Enter on an armed agent cancel dialog cancelled the task.

## Decision
- **One input clock.** `src/mainview/user-input-activity.ts` holds the capture listeners the heartbeat used to own; the heartbeat reads it, and `dialog-keyboard-guard.ts` imports it first so swallowed keys still count. Deliberate input = `keydown`, `input`, `pointerdown` (not pointer movement), plus input inside an artifact frame. It is per page, so a remote browser tab behaves like the desktop window. Host HID idle (`dev3 ui state`) is not used: it is macOS-only, does not exist for a remote tab, and counts typing in other apps, which cannot land on our dialog.
- **One turn.** `src/mainview/unsolicited-dialog-turn.ts`: at most one unsolicited dialog per page, granted only after 15 s without deliberate input, kept until it closes. `ConfirmHost` (agent-initiated confirms) and `App.tsx` (launch/secret queue) both take turns from it; a confirm the user asked for goes ahead of a held one. Answering a dialog no longer restarts the window (see the supersede note above); typing or clicking elsewhere does.
- **Requests held for the user's sake do not self-approve.** At each beat the renderer heartbeat lists the queued-but-undrawn requests (`heldRequestIds`) — but only while the input gate is what keeps them off screen: no unsolicited dialog is up and the user typed or clicked within 15 s (`agentRequestsHeldForInput`). A request merely waiting behind another dialog is not held and keeps its deadline, so a launch queued behind a dialog an absent user never answered (a merge offer, an agent confirm) still approves itself as before. `agent-requests.ts` treats the list as a 10 s lease: a deadline that arrives while held re-checks every 2 s instead of approving, and the next display re-arms the full delay (`markAgentRequestShown`, now also after a hold, not only on first show). A lapsed lease (page closed or frozen) restores the old rule; a check that ran a lease late (the machine slept) gets one extra lease for the holding page to beat again first.
- **The CLI says why nothing is on screen.** A wait still running after 3 s prints once that the dialog opens after 15 s without typing, clicking or holding a key (`withWaitHeartbeat`), so a person who typed `dev3 task move …` in a task's own terminal is not left staring at nothing.
- **Typing into a visible dialog.** A character key landing on an unsolicited dialog's button disarms it again (guard), so a blind `cmd<Tab><Enter>` burst answers nothing.

## Timers and the CLI
The CLI's waits are unchanged: 10 minutes (launch: at least auto-approve + 2 min). A hold never voids a request: complete/cancel/reset/launch stay pending in the app after the CLI gives up and a later answer still applies, as before. A held launch can therefore self-approve after its CLI stopped waiting — the same outcome as a late manual answer. Secret requests keep their hard 10-minute expiry: a secret delivered after the agent stopped waiting would run a command nobody reads. Extending the CLI wait while held was rejected: it needs a keepalive protocol and the agent's own tool timeout caps it anyway.

## Risks
A user who never pauses for 15 s never sees a request; the CLI times out first. A command the user typed in a task's own terminal is an agent request too, so its dialog also waits 15 s (the CLI line above explains it). With two clients, one that already shows a request keeps its countdown while another holds it, so its countdown can read 0:00 until the holding client displays it and re-arms the deadline. A remote tab can hold requests (it can also approve them, so this is no new power). Merge-completion offers and auto-hibernate suggestions are not gated: the former can be the user's own action (`force`).

## Alternatives considered
Gating in bun from heartbeat idle: one more hop and still per-client. Pausing the bun timer via a dedicated RPC: needs its own liveness; the heartbeat already has one. A non-modal "request waiting" indicator: would add a surface; the card bell and `dev3 approvals list` already exist.
