# Keep a prompt until the session holds it

## Context
A worker went silent while its turns were starting. The user's messages disappeared from the chat, and the agent never saw them.

## Investigation
The live ledger showed runs with `unresponsive-worker` ends and no `promptSent: false`. A dead worker cannot say whether pi had the prompt, and the host read that as delivered. It deleted the inbox files of queued messages. A direct message survived only in `retry-input.json`, which the next send overwrote. A view opened before pi stored the prompt had no source for it at all.

## Decision
The session file decides. pi stores the user message before it asks the model, so when a turn did not settle and the session holds nothing since its start (`harness/unsent-prompt.ts`), the prompt was not delivered:

- Queued messages return to the queue, also after dev3 itself died (`lost-steers.ts`).
- A failed direct message keeps its Retry. The next message, or any other turn, moves it to the queue first, so the older one goes ahead.
- An edit's text goes to the queue, and a stopped message returns to the composer.

`HarnessConversation.runningPrompt` carries the prompt of a starting or running turn until the session has it.

## Risks
An extension command that hung may have acted before it died, and leaves no user message. Its text returns to a held queue, so only the user or a new message sends it again. An unreadable or broken session counts as stored: the message is then not sent twice, but it may still be missing.

## Alternatives considered
Writing the prompt into pi's session from the host would make two writers of one file. Retrying queued batches automatically would resend other agents' traffic without anyone looking.
