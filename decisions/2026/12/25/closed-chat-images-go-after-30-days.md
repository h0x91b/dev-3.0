# Chat images go 30 days after their task closes; a line in `removed.json` says they were there

## Context

Images are about 60% of all dev3 Agent chats on disk and nothing removed them. The user ruled: keep them for a while like shared media, then throw them away; if a task comes back, a placeholder must tell the agent an image was there.

## Decision

- **Rule** (`src/shared/chat-image-retention.ts`): a completed or cancelled task loses every chat image 30 days after `movedAt` (fallback `updatedAt`), with no tiers by count. An open or hibernated task never does. The first run on a machine records `chatImagesStartedAt` in `worktree-cleanup.json`; a task closed before it keeps its images until the later of close + 30 days and that run + 7 days. It has a field of its own because the media's grace is long over on most machines.
- **Pass** (`src/bun/chat-image-retention.ts`): part of the daily job, behind `autoCleanupTaskHistory`. It covers `images/` and `question-pictures/` of the chat, of `chats/<id>` and of their `subagents/`. Each chat is worked on under its run lock; the files go inside `updateTaskWith`, on the task as read under the board's lock, so a task reopened meanwhile keeps everything.
- **What stays**: `removed.json` in the same folder, written and synced before the first unlink: per file the time, the days since the close and the SHA-256 of its base64. The `img-` name and a context fold's record were made from that hash, so both still resolve. An existing file always wins over its line, so a crash in between reads as present, and the next run finishes. The same picture attached again shows again.
- **Images still inside a session** (chats no turn opened since `decisions/2026/12/23/harness-images-beside-session.md`): once due, the same converter moves them out first, one session a run, only with twice the file's size free. Every other line keeps its bytes, and a failure leaves the original for another day.
- **Reading**: in the worker the block becomes a text with the type, pixel size, bytes and days. It keeps its `dev3Image` key, so a later rewrite does not lose it, and it still counts as an image block, or the numbers of later blocks would shift and break the agent's folds. `readHarnessMessageImage` and `readHarnessQuestionPicture` answer `removed`; a subagent call or an image edit naming the image gets the reason in one sentence.
- **Never touched**: links (every level is checked with `lstat`), files with unknown names, a file another task's record or text names, dev3's media library, and all text.

## Risks

- An older dev3 on the same machine shows its usual "no longer in the conversation" and sends the agent the line's old sentence ("An image is here, kept in ... This version of dev3 cannot show it"). No failed turn, but it does not say the image was removed. It keeps the new fields of `worktree-cleanup.json`; if it wins the day's claim, the pass waits a day.
- An image inside the details of an old approval card, or attached to a message that never left the inbox, is not covered.
- `doctor` reads the sessions of closed tasks to count what is inside them.

## Alternatives considered

- **Rewriting the session line of each removed image:** touches history, and a crash could leave the line and the file disagreeing.
- **An empty file or one marker file per image:** as many files as before, and older versions would read an empty image.
- **One date per chat instead of per file:** wrong once a task is reopened and closed again.
