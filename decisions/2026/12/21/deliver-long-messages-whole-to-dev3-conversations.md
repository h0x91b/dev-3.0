# Deliver long messages whole to dev3 conversations

## Context

A 2 886-byte Russian image-annotation review reached a dev3 harness coordinator as "This message is … bytes — longer than one terminal read can carry whole … Read it in full and act on it: <path>". The spill to a file exists because a terminal agent reads its pty about 1 KiB at a time and can lose the head of anything longer (`spill-at-the-pty-chunk-boundary`). A dev3 conversation takes text through its on-disk inbox and has no such limit, but the spill ran in `sendMessageImmediately` and `scheduleMessage` before the router (`deliverAgentPrompt`) knew where the message was going.

## Decision

The message is sized only once its recipient is known: `deliverToTarget` (`src/bun/scheduled-message-scheduler.ts`) resolves the target, asks `routesToHarness` (`src/bun/agent-prompt-delivery.ts`), and `sizeForRecipient` spills for a terminal or keeps the whole body for a conversation. The verdict travels to `deliverAgentPrompt` as `harness`, so the router never re-decides differently and types an unspilled body into a terminal. The spill stays the single seam for every terminal recipient.

A queued message still stores a long body at rest through the spill (tasks.json size, unchanged from `spill-oversized-agent-messages-to-a-file`). Delivered to a conversation, the host reads the body back, enqueues the whole text and deletes the file; refused, the file stays and the log row keeps pointing at it. Because the size is decided at fire time, a primary that moved between a chat and a terminal since queueing gets the right shape.

The harness protocol body drops the terminal-only "a long message arrives as a file path" guidance; terminal bodies are byte-identical. The launch handoff note keeps asking for reports as files, but a launcher in a dev3 conversation (`launcherReadsWhole` in `src/bun/agent-launch-handoff.ts`) is given the durability reason instead of the lost-head one. `routesToHarness` lives in `src/bun/harness-sender.ts`, beside `targetChatId`, so that light module can use it.

## Risks

A long body now sits in the message log as text, so the traffic view shows it clipped at the log's 8 KiB row cap (marked) rather than as a pointer. A conversation's genuine limit (100 000 characters per inbox message) refuses loudly as `harness-refused`; nothing is clipped silently.

## Alternatives considered

Skipping the spill in `sendMessageImmediately` behind a "recipient is a conversation" check: it decides before author and primary resolution and duplicates the router's rule. Moving the spill into the terminal arms of `deliverAgentPrompt`: cleanest in principle, but the hook drain, the message log and the toast all read `spilledPath` above that seam. Storing queued bodies inline when the recipient is a conversation at queue time: re-opens the tasks.json bloat and still has to handle a primary that changes before the fire.
