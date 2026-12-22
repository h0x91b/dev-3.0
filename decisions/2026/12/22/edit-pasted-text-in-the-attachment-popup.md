# A draft's pasted text is edited in the attachment popup

## Context

A long paste in the dev3 Agent composer becomes a card. The popup of `harness-attachment-preview-popup` already showed its text, but nothing on the card said it opens, and the text could not be changed.

## Decision

- **One popup, two modes.** A `PreviewItem` with `edit` (a draft's paste) gets Cancel and Save in the header; without it (sent, running, queued) the same field is read-only. The field is a plain `<textarea>` (`PastedTextArea.tsx`): the caret, selection and Select all stay in the text, and nothing is parsed as markup.
- **Cards name the action:** "42 lines · Edit" in the draft, "· View" once sent, and a number when there are several.
- **Save swaps the text under the same key** (`editPaste` in `HarnessComposer.tsx`), so order, focus and everything else in the draft stay. It is refused, with the edit kept on screen, when the draft no longer holds that paste or a send is already carrying the old text.
- **Empty text is never a silent delete:** Save is off and a separate button removes the paste.
- **An unsaved edit outlives its chat going off screen.** `closeAttachmentPreviewOf` parks it with its selection and scroll; the tray reopens it when that chat shows again. It counts as unsent input, so a pending restart waits for it.
- **`tabIndex={0}` on the cards and header buttons:** WebKit's default Tab order skips plain buttons.

## Risks

- Parked edits and attachments live in memory, like every draft attachment: a page reload loses them.
- WebKit lays out the whole field on each key. Font ligatures made that 1.4 s at 990,000 characters; without them it is about 0.25 s there and 0.03 s at 100,000.

## Alternatives considered

- **A separate editor dialog:** a second surface for the same text.
- **Expanding the paste inside the composer:** the box would push the conversation away, which the card exists to prevent.
- **A code editor component:** line numbers and highlighting nobody asked for, at a large bundle cost.
