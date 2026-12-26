# Images the user attaches to a dev3 conversation message

Superseded in part on 2026-12-21 by `decisions/2026/12/21/harness-attachment-preview-popup.md`: thumbnails open in a centred popup on every row, live and queued included, no longer as a dock tab.

Superseded in part on 2026-12-25 by `decisions/2026/12/25/harness-files-as-paths.md`: a dropped, picked or pasted file that is not a picture of at most 4 MB is now uploaded to the worktree uploads folder. "Drops never reach ... the worktree upload" holds only for the pictures in the tray, and the composer refuses pictures by count and total size, no longer by the size of one.

Superseded in part on 2026-12-23 by `decisions/2026/12/23/harness-images-beside-session.md`: images no longer stay in the session file as base64.

## Context

Direction C's attachments slice A1: the user can attach images to a message in the dev3 harness composer. pi 1.7.0 takes them as `session.prompt(text, { images })`, resizes them, stores them as base64 inside the user message in the session JSONL, and swaps them for "(image omitted: model does not support images)" when the model's catalog `input` has no `"image"`.

## Decision

- **The host trusts nothing about an image.** `checkPromptImages` (`src/bun/harness/prompt-images.ts`) refuses an over-long string before decoding it, types each image by its bytes (`imageMimeOf`), not by the declared type, and enforces the limits in `src/shared/harness-conversation.ts`: 8 images, 4 MB each, 16 MB together (one RPC carries them). The composer applies the same limits first and names each refusal in its tray.
- **No reader loads image bytes except one.** The transcript parses user lines with the base64 cut before `JSON.parse` (the `IMAGE_DATA` cut tool results had, anchored to `"type":"image"` so a tool argument named `data` survives) and returns `images: [{ index, mimeType }]`. `readUserMessageImage` is the only reader that parses an image, one line at a time, behind `readHarnessMessageImage`. The usage readers never parse user lines. So a session full of screenshots costs the 200-message read only the regex pass over those lines.
- **A model without image input is named before send.** Models list `images: true` from pi's `model.input`; the tray warns when the chosen model lacks it.
- **Drops never reach the browser or the worktree upload.** The conversation view and the composer handle file drops themselves and forward them to the tray; a file that lands on the dock is swallowed by `TaskWorkspacePane`. The terminal's worktree upload is not on this path.
- **The running prompt shows what this window sent** (`rememberSentImages`, one run per task, forgotten once no run is live); another window sees only how many (`turn-started.images`).
- **Renderer caches are bounded by size.** The stored-image read cache keeps 32 MB of base64, least recently read dropped first; unsent drafts' attachments (images and, since A2, pasted text) keep 32 MB across tasks, never the task being written in; a task whose draft lost them says so in its tray when it shows again. A failed read is told apart from a gone image and retried on click. Nothing uses object URLs, so nothing needs revoking.
- **Stored thumbnails load as their row nears the screen** and open as a dock tab (item kind `image`, id `image:<entryId>/<index>`), inline where no dock fits.

## Risks

- pi reports no per-image token count. An image's cost shows only inside the next reply's input tokens, which the meter and Session usage already read.
- Images stay in the session file for good (pi's design), so the file grows by their resized base64.
- The live-prompt cache is per window: a remote browser that did not send the images shows a count instead.

## Alternatives considered

- **Upload images into the worktree and send paths**, as the terminal does. Rejected: the agent would read them through a tool call, not as model input, and the files would pollute the branch.
- **Ship the base64 with the conversation payload.** Rejected: the 200-message read would carry megabytes on every refresh.
