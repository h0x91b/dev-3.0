# An answer in a discussion streams as a preview of an unfinished tool call

## Context

The agent answers a discussion with `reply_in_discussion` (`decisions/2026/12/22/margin-discussions.md`), so the answer appeared only when the whole call was written. The user wants to see it grow, like the main reply.

## Investigation

pi passes every provider's pieces of a call's arguments on as `toolcall_delta`, and they already reached the host, which dropped them. Anthropic (with `eager_input_streaming`), OpenAI Responses and Codex, OpenAI-compatible, Mistral and Bedrock send pieces. Google sends the arguments whole: the answer appears at once, as before.

## Decision

- **The host reads the partial arguments** (`src/bun/harness/discussion-preview.ts`) with pi's own incremental parser, and pushes new text at most every `DELTA_FLUSH_MS`, as the main reply. The worker only names the call at its start (`host-event.ts`).
- **A preview waits for its thread's id.** It shows only once the whole id names a thread that `onDiscussion` would accept (`answerable`). `discussionId` comes first in the schema and models keep that order, so the wait is rarely seen. Guessing "the one thread asked about" was rejected: a turn can hold several threads and older ones can be answered again, so words could show in the wrong one and then move.
- **Only the ledger holds answers.** A preview is a separate push and a separate field, never a message of the thread: it counts as no answer, marks nothing unread and is not announced. A failed call, a message cut short, the next message and the end of the turn each take it away.
- **One row.** The preview has the id its answer will have (`discussionAnswerId`), so React keeps the row, and an answer told both ways shows once.
- **Each piece says where it goes** (`from`), so a repeated one changes nothing and one after a gap waits for the next full read of the chat.
- **The window keeps previews in their own store** (`discussion-preview-store.ts`): a piece redraws one card, not the chat.

## Risks

- A provider that names a call only after its start gets no preview; the thread then says "The agent is answering" until the answer is there.
- A model that writes the text before the id shows it all at once when the id arrives.

## Alternatives considered

- **Partial answers in the ledger:** a crash would leave half of one looking finished.
- **Sending the whole text each time:** simpler, but the traffic grows with the square of a long answer.
