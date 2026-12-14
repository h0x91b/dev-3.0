# Hold unsolicited dialogs until the user is idle

## Context
Agent approval modals (launch, resume/wake, hibernate, start-after, completion, cancel, reset, secrets) opened the moment the request arrived, taking focus mid-typing. The keyboard guard (`decisions/2026/10/16/dialog-keyboard-guard.md`) swallowed keys for 700 ms, so typed characters were lost, and after any pause a shell completion `Tab` moved focus from the safe button to Approve and the next `Enter` answered it: reproduced in a real browser, where Tab+Enter on an armed agent cancel dialog cancelled the task.

## Decision
- **One input clock.** `src/mainview/user-input-activity.ts` holds the capture listeners the heartbeat used to own; the heartbeat reads it, and `dialog-keyboard-guard.ts` imports it first so swallowed keys still count. Deliberate input = `keydown`, `input`, `pointerdown` (not pointer movement), plus input inside an artifact frame. It is per page, so a remote browser tab behaves like the desktop window. Host HID idle (`dev3 ui state`) is not used: it is macOS-only, does not exist for a remote tab, and counts typing in other apps, which cannot land on our dialog.
- **One turn.** `src/mainview/unsolicited-dialog-turn.ts`: at most one unsolicited dialog per page, granted only after 15 s without deliberate input, kept until it closes. `ConfirmHost` (agent-initiated confirms) and `App.tsx` (launch/secret queue) both take turns from it; a confirm the user asked for goes ahead of a held one. Answering is a click, so the next queued dialog waits its own 15 s: never a burst.
- **Held requests do not self-approve.** The renderer heartbeat lists every queued-but-undrawn request (`heldRequestIds`). `agent-requests.ts` treats that as a 10 s lease: a deadline that arrives while some live client holds the request re-checks every 2 s instead of approving, and the next display re-arms the full delay (`markAgentRequestShown`, now also after a hold, not only on first show). A lapsed lease (page closed or frozen) restores the old rule: the deadline fires, so a dead window still cannot stall the agent.
- **Typing into a visible dialog.** A character key landing on an unsolicited dialog's button disarms it again (guard), so a blind `cmd<Tab><Enter>` burst answers nothing.

## Timers and the CLI
The CLI's waits are unchanged: 10 minutes (launch: at least auto-approve + 2 min). A hold never voids a request: complete/cancel/reset/launch stay pending in the app after the CLI gives up and a later answer still applies, as before. A held launch can therefore self-approve after its CLI stopped waiting — the same outcome as a late manual answer. Secret requests keep their hard 10-minute expiry: a secret delivered after the agent stopped waiting would run a command nobody reads. Extending the CLI wait while held was rejected: it needs a keepalive protocol and the agent's own tool timeout caps it anyway.

## Risks
A user who never pauses for 15 s never sees a request; the CLI times out first. A remote tab can hold requests (it can also approve them, so this is no new power). Merge-completion offers and auto-hibernate suggestions are not gated: the former can be the user's own action (`force`).

## Alternatives considered
Gating in bun from heartbeat idle: one more hop and still per-client. Pausing the bun timer via a dedicated RPC: needs its own liveness; the heartbeat already has one. A non-modal "request waiting" indicator: would add a surface; the card bell and `dev3 approvals list` already exist.
