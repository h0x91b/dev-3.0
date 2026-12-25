# A dev3 Agent chat's images live in files beside its session

Superseded in part on 2026-12-25 by `decisions/2026/12/25/closed-chat-images-go-after-30-days.md`: image files of a closed task are deleted after 30 days, and its session may be converted by the daily job without a turn.

## Context

pi stores images as base64 inside the session file. One coordinator's file reached 207 MB, 126 MB of it in 369 images, and every turn start reads the whole file. The user asked for images in files of their own, with existing chats converted on their own and nothing broken.

## Investigation

- Of those 207 MB the model still saw about 3 MB: the rest predates the last compaction or was dropped by a `context_edit`. In other chats (video work, 37-40 MB) nearly every image is still in context, so splitting the history alone would not shrink them.
- Almost no image is stored twice (3 MB of 126), so deduplication is not the gain.
- On copies of real chats: 207.8 to 76.3 MB in 0.6 s; 78.0 to 2.9; 50.4 to 1.9; 39.9 to 1.5; 36.9 to 1.7. The model's context and every entry read back identical.

## Decision

- **Where:** `src/bun/harness/stored-images.ts`. Bytes go to `<session dir>/images/<sha256>`, raw. A subagent's go under its own session folder.
- **What the line holds:** a `text` block with a sentence and a `dev3Image` key naming the file. An older dev3 or pi reads valid text, never broken base64 that a provider would refuse on every request.
- **In the worker** the block is an image again, its bytes read on first use, with its keys in the original order. No other worker code knows about the files.
- **pi's write step** (`_persist`, not public) is wrapped on the session object. A pi without it fails the turn loudly instead of writing base64 again.
- **Host readers** go through `parseLine`, `textOf`, `readUserMessageImage`, `readChatImages` and the conversation search.
- **Existing chats** convert in place at the start of their next turn, under the task's run lock: images first (fsynced), then a new file with every other line byte for byte, then one rename. Any failure keeps the old file and the next turn tries again. A planned restart and a crash continuation skip it, since both check the file's identity.
- **Copies of context edits go too.** A `context_edit` or `context_fold` result kept its whole plan in `details.drafts`, though pi writes every edit as an entry of its own. The stored list is now empty (it stays a list: `meter.ts` knows an accepted edit by it). 10 MB of the 207 MB session.
- **Stays inline:** base64 under 4,096 characters, and base64 that would not encode back to the same text.

## Risks

- After a downgrade, converted images show as a sentence. The files stay, so upgrading brings them back.
- Copying a session file without its `images` folder loses the images; each then reads as the sentence.
- Nothing deletes an image file. An image goes when its chat's folder goes.

## Alternatives considered

- **A reference inside `data`:** an older dev3 would send it to the provider as a broken image.
- **Convert every chat at startup:** a mass rewrite the user did not wait for, against the on-disk rules.
- **Convert only new images:** existing chats would stay as large as they are.
- **Only split the history:** does nothing for images still in context.
- **Split it as well, leaving out what the model no longer sees:** not done here. The meter, the skills, on-demand tools and image refusals replay the whole branch, so dropping entries changes what they say unless each writes a checkpoint first. With images and copies gone, opening that session takes about 150 ms of CPU instead of 350.
