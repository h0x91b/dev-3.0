# Ask the host about a send whose answer was lost

## Context
A dropped connection rejects a chat send exactly like a refusal, although the host may already have the message. Calling that "Not sent" invites a second send.

## Decision
Each send, steer, queue, edit and `/compact`, and each answer or reply from Topics, carries a `sendId`. The host remembers how the last 200 ended (`src/bun/harness-deliveries.ts`), and `sendOnce` (`src/mainview/harness/send-delivery.ts`) asks `getHarnessDelivery` after an `AnswerLostError`. The message itself is never sent again. The failure is kept per chat outside the composer, so it shows when the user returns.

## Risks
The memory is lost when dev3 restarts, and a message that never reached the host has no record. Both answer "unknown", and the chat says so. Send stays held while dev3 is asked: about a minute at most when connected, up to five minutes while the connection is down.

## Alternatives considered
- Sending again with the same id and dropping duplicates on the host: breaks after a restart, and the user asked for no automatic resend.
- Searching the conversation for the same text: two equal messages ("ok") cannot be told apart.
