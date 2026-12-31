Superseded on 2026-12-31 by `decisions/2026/12/31/work-analytics.md`: work events now share a counted queue; 1,000 is the claim size, not a retention limit.

# Count new conversations on the host, send through one window

## Context

A launch dialog returns before preparation finishes, and many starts have no dialog. GA4 consent, identity, session and device data already belong to the renderer.

## Decision

Record a new terminal session at commit (after blocking setup or OpenCode prompt delivery where applicable), or a prepared Bobr chat when its initial prompt is accepted or intentionally empty. Count an added chat or pane once, not a resumed conversation. Carry the coarse source through pending preparation; agent requests include coordinators, regardless of who approves them.

The host queues only allowlisted fields and broadcasts an empty wake. After GA initialization and on each wake, consenting windows race for a synchronous destructive read. Check consent when recording, claiming and sending. Never put a task, model, account, launch id or typed name into the queue.

## Risks

This measures a committed launch, not a successful model turn or the lifetime of a CLI. No window means delayed reporting, with the receiving window's session and time. The last 1,000 starts survive in memory only; quitting, opting out, a lost claim or a network failure can lose events. There is no retry after handoff.

## Alternatives considered

Broadcasting the event itself multiplies starts by window count. A separate host transport would bypass the renderer's build-time consent gate and duplicate GA session handling. A durable queue would retain activity across application restarts.
