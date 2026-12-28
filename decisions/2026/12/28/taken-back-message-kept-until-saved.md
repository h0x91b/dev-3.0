# A message taken back stays on disk until the page has saved it

## Context

Taking back a steer or a queued message deleted its file at once and handed the text to the page, which saves 300 ms or more later. With the chat off screen the text waited in the main process's memory with no limit. A kill in between lost words the user wrote.

## Decision

`src/bun/harness/taken-back.ts` holds such messages in the chat's `taken-back.json`, written before the queue's file goes. The page releases one only after its draft is on disk (`flushUnsent`). After a restart the existing `listRecalledHarnessSteers` hands back what was not released. Delete in the tray keeps nothing.

## Risks

- A kill between the page's save and the release puts the text in the box twice. That is the cheaper mistake.
- An older dev3 ignores the file; the text comes back once a newer one runs.

## Alternatives considered

- **Mark the inbox file as taken back:** every reader of the queue, older versions included, would have to skip it, or it would be sent.
