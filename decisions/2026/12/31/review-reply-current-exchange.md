# A review reply sends the current exchange, not the thread

## Context

Replying in a review thread rebuilt the prompt with the root comment and every past reply. It grew with each round, could pass the message limit, and for a terminal agent each send spilled another full copy to disk.

## Decision

A reply carries the anchor, the latest agent reply, the user's own message right before the new one, the new one, and the path of the thread's history file (`sendReviewReply`, `src/bun/review-history.ts`). The root comment goes by reference only: its text is message 1 of that file, never in the reply.

- One file per thread, `messages/review-<comment id>.md`, appended to: an agent keeps one path per thread and the earlier text is not copied again. It is rewritten only when the root comment or its anchor changed.
- How many replies came before the new one is the count the user's view held, not the record's, so an agent reply that landed meanwhile is not presented as the one being answered.
- When the file cannot be written the reply is still sent: it says the history is unavailable and names `dev3 review list --json`.
- The task store is written as before: the whole thread stays on the task record.
- The file stays as long as the other files in `messages/`.
- The footer stays short on purpose: a terminal agent gets at most 1,000 bytes typed, and a longer one turned even a one-word reply into a file.
- The new reply has no number in the payload: a message that landed meanwhile may already hold the next one in the file.
- When the user edited the root comment, or never sent it, the footer says the agent has not been sent its current text: otherwise the agent keeps the old wording. Rejected: blocking the reply until the comment is resent, an extra step for the user.
- In streamer mode "Show original" blurs absolute paths: any in quotes, and those under the usual roots, up to a space, in plain text. A relative path or a web address with such a folder is blurred from it on: the safe side. The payload keeps them.

## Risks

An agent that lost the context has to open the file to see what the thread is about.

## Alternatives considered

Repeating or clipping the root comment in each reply: rejected, the agent has already had it and can open the file.
