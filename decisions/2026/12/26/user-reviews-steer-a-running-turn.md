# The user's reviews steer a running dev3 Agent turn

Superseded in part on 2026-12-26 by `decisions/2026/12/26/everything-but-tab-steers.md`: dev3's own text, the Commit, Create PR and Rebase buttons included, steers too, through one `steerWaiting`.

## Context

A review comment sent while dev3 Agent worked waited in the queue until the turn ended, as if queued with Tab. Text typed with
Enter meanwhile overtook it. The user wants reviews treated as their own message: the sooner the agent sees one, the better.

## Investigation

- Reviews reach the inbox through `sendAgentMessageNow`, which stamps `origin: "user"`. The inbox recorded that as `human` but
  filed the message as traffic, and only traffic with a recorded agent sender was steered.
- Artifact forms and live pages went out with no origin at all.
- A turn that is still starting takes no steers, so an Enter or a review sent in that moment also waited for its end.

## Decision

- `enqueueHarnessPrompt` with `origin: "user"` calls `HarnessConversations.enqueueUser`: the message is filed as the user's own
  (`from: "user"`) and takes the path of their Enter. Recall, Escape, the tray, restart and crash recovery need nothing new.
- It is filed before anything starts and carries the sender's message id, so a crash or a repeated delivery neither loses nor
  doubles it. Idle, it starts a turn alone, beside an open question and past a queue a Stop holds.
- `InboxMessage.now` marks what the user sent for now (Enter included), as opposed to Tab. `steerSent` hands every waiting one to
  the running turn in filing order: when it starts, after a provider backoff, after a restart, and when another dev3 process filed it.
- The coordinator's board trailer is left off these messages, as it is for typed ones: a recalled review returns as written.
- The tray row shows the comments' words instead of the envelope (`rowText`).
- "Send later" and saved drafts steer once their moment comes. The Commit, Create PR and Rebase buttons send dev3's text, not the
  user's, and still wait for the turn to end.
- A live page open in a browser tab posts to a loopback server any local process can call. It steers (`fromPage`), but no log row
  or last word calls it the user's. The same page in dev3's own viewer does count.

## Risks

- An older dev3 ignores `now` and sends such a message after the turn, as before.
- After a Stop, an Enter message or review the agent had not read joins the user's next turn instead of following it.
- Recalling a review puts its full text, markers included, into the message field. The comment stays marked as sent in the review.

## Alternatives considered

- **Steer `human` traffic through `steerAgentMessages`**: such rows cannot be recalled or sent with Escape, stop at the traffic
  size bound, and are pulled out of the turn when the agent asks a question.
- **Call `steer` from the RPC**: loses the message id that makes a repeated delivery safe, and starts a turn before the message is on disk.
