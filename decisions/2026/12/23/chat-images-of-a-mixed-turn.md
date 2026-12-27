# Images of a turn that carries several messages

Superseded in part on 2026-12-27 by `decisions/2026/12/27/quit-turns-go-on.md`: an interrupted turn with a resized image goes on by itself; pi's exact notes are left out of the comparison.

Extends `decisions/2026/12/21/harness-attachment-preview-popup.md`.

## Context

A user's message with three screenshots reached the model whole, but its cards in the chat showed the "no longer in the conversation" icon, next to a peer's message sent in the same turn and an empty bubble above. Three separate causes:

- The running prompt's cards read by run id. The host resolved every inbox message of that run and gave up on all of them when one was not the user's, so a peer's message hid the user's images and pastes. An edited or retried prompt is in no inbox file and was not found either.
- A queued message of images alone is an empty string in the joined prompt. It showed as an empty bubble, and all images of the turn sat under the last words, whoever's they were.
- pi appends `[Image: original …, displayed at …]` to the stored prompt for an image over 2000 px, and `send` trims the joined prompt. Either made the stored text differ from what dev3 recorded, so the message lost its parts: sender cards, pasted chips, the steered mark.

## Decision

- **The turn this host runs answers for its own images** (`TaskTurn.images`, `pastes`); the inbox files answer for a batch's pastes and for a run held elsewhere. A peer's message counts as carrying no attachments instead of failing the read.
- **The inbox log records how many images a user's message carries** (`InboxLogRecord.images`, additive), and the split puts that count on its text part. The view gives each row its own run of images. When the counts do not add up to what is stored, all go under the last words, as before.
- **The transcript reader takes pi's size notes off the text into `imageNotes`**, only at the end of a message that has an image and only in pi's exact wording. The session file and what the model reads are unchanged.
- **Recovery still reads the stored prompt whole** (`storedText` in `recovery.ts`, plain `textOf` in `lost-steers.ts`), so what continues by itself after a crash is what continued before: a prompt pi noted, and a batch whose wordless end was trimmed, wait for the user.
- **Wordless messages at either end of a batch are skipped when matching**, so turns already stored get their parts back with no migration.

## Risks

- pi may reword its note after an upgrade. `harness-contract.test.ts` ("prompt-images") sends a 2600 px image through real pi and fails then.
- A turn stored by an older dev3 has no image counts: its images stay under the last words, with no empty bubble.
- An interrupted turn with a large screenshot never continues by itself, unlike one with a small image. That is the old policy, kept on purpose; `crash-driver.ts` (`images-small`, `images-large`, `images-stopped`) proves both over a real SIGKILL. Changing it is its own decision.

## Alternatives considered

- **Skip the peer's message and keep reading inbox files for images:** fixes the report, not edits and retries, and reads every image of the batch from disk once per card.
- **Keep the notes and allow any suffix when matching:** a stored message could then match a turn it did not come from.
- **Turn off pi's resize:** changes what the model receives and can exceed provider limits.
