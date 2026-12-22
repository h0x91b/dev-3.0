# Chat attachments open in a popup, read by the pending message's own id

## Context

A sent message's images and pasted text opened as dock tabs, and only on stored rows: a live steered row, the running prompt and the Up next tray carried a bare count ("1 image") with nothing to click. On a wide screen three image tabs split the dock into strips too narrow to read. The user asked for a centred popup over the whole app, like the task's Media viewer, on every row.

## Decision

- **One popup, no dock tabs.** `AttachmentPreview.tsx` is a module store plus `AttachmentPreviewHost`, mounted once in `App.tsx` beside the confirm host. Every card (`MessageAttachments.tsx`, the composer tray, the user's own queue rows) calls `openAttachmentPreview(items, index, trigger)`. The dialog fills the window, fits the image, zooms and pans with the shared pinch-zoom hooks, steps through the message's attachments, and Esc closes only it. The `image`/`pasted` item-tab kinds are gone.
- **Pending rows read by inbox or run id.** `readHarnessPendingAttachment({ source: { inbox } | { run }, kind, index })` serves a steer or queued message from its inbox file (the user's own only, matched by directory listing) and the running prompt from its ledger `run-start` or the in-memory direct send. It is scoped to the task's own data dir, returns a data URL only for the accepted image MIME types, and pastes as text.
- **The popup reads every item when it opens.** A live row's attachments vanish from the host once the turn ends and the inbox file is settled; prefetching keeps the open popup on the same item through that handover. A `null` pending answer is never cached, so the stored row reads again after the reload.

## Risks

- A pending read after the turn ended returns nothing until the stored row replaces the live one; the card shows "no longer in the conversation" for that moment.
- Queue-row pills stay out of the tab order (`tabIndex -1`) so the tray keeps one tab stop; Space on the focused row opens the preview instead, hand-written because Space is a reserved keymap code (`harness-queue-preview` lists it).
- The preview remembers the conversation that opened it (`data-conversation`) and closes when that view unmounts, so switching chat tabs or tasks never leaves another chat's attachment on screen.

## Alternatives considered

- **Keep dock tabs and add them to live rows:** rejected by the user; narrow tabs are the complaint.
- **Send image bytes in the `steer-delivered` push:** bloats every push and the in-memory transcript with base64 nobody may look at.
- **Reuse `ImageLightbox`:** it takes worktree paths and has no pastes, focus trap or zoom; the harness kit's controls were the closer fit.
