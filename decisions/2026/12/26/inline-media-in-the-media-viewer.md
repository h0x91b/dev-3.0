# A file shown in a dev3 chat is filed in Media and opens in the media viewer

## Context
Pictures and clips in a dev3 Agent reply (`<media>`) opened in a viewer of their own with no markers and no comments, so the user could not say what was wrong with them. He asked for one viewer: the task's Media, on the same file.

## Decision
- **One viewer.** Expand opens `TaskImageViewer` through `dev3:openImageViewer`. The expanded `<dialog>` and the web branch of `AttachmentPreview` are gone. A clip is paused in the chat and opens at the same second; the frame of a web clip answers a `hold` message with its time. The block's files are put side by side in the list the viewer gets.
- **Filed when the reply ends** (`keepFinishedReply`, `src/bun/reply-media.ts`): the host reads the closed blocks of a message that ended by itself, copies each worktree file and appends an ordinary `SharedImage` that is already read. No renderer has to be open, and a stopped or streaming reply files nothing. Old replies are filed on Expand only.
- **The version on screen, not the path.** `readHarnessImage` and `getHarnessMediaUrl` return a `version` (the picture's SHA-256; for a clip a hash of path, size and mtime). Expand sends it back. A file changed since opens from its copy, or says it cannot, and never shows other content under the user's comment.
- **Once per content.** Only a stored file of the same size and kind is read and compared. `dev3 show-image` of a filed file takes the record over (same id and path, unread again, newest), so its comments stay.
- **The comment knows its chat.** `ReviewComment.conversation` names the chat that showed the picture, and `sendAgentMessageNow` delivers there; a batch is split per chat. Before, every review went to the main agent. A chat closed since leaves it to the main agent.
- **Disk.** The limits of the chat hold (4 MB a picture, 300 MB a clip). Clips copied without a click stop at 1 GB per task; past that a clip is copied when the user expands it. On APFS a copy is a clone and costs nothing until the original changes. Closed tasks lose large clips by the rules Media already has.
- **The chat's own pictures open there too:** `ask_user` pictures, images the user sent, generated images and worktree pictures in plain Markdown. The chat names one by a `ChatImageRef`, never by bytes or a path, and the host reads it by the rules that let the chat show it (`keepChatImage`). Question pictures and generated images are filed when they are made. An image the user sent and a Markdown picture are filed on Expand, with the other images of that message. A comment is an ordinary message, so it neither answers nor closes a question.
- **Web files are downloaded by the host, on Expand only,** after the reader had loaded them in the frame. Commenting needs the bytes, and the page cannot read them. `reply-media-download.ts` takes `https:` names only, checks every resolved address inside the connection's own lookup, follows redirects within the origin, sends no cookie or referrer, and keeps only what its bytes say is a picture or a clip. The stored source has no query, which may be a signature. Other loaded pictures of the block follow in the background; other clips do not.

## Risks
- An older dev3 on the same machine shows these records like any other and ignores `conversation`, so it sends the comment to the main agent.
- A clip edited in place with the same size and mtime counts as unchanged.
- A web file behind cookies or a one-time link shows in the chat but cannot be copied; the reason and the link stand under it.
- Content already in Media keeps its first name and caption: a question picture the user had sent before is called `image-1.png` there.
- Files in a subagent's answer are filed on Expand, not by themselves.

## Alternatives considered
- **Filing from the renderer when a tile is drawn:** nothing is filed while nobody looks, and opening an old chat would file its whole history.
- **Sending the picture's bytes from the page:** no host download, but web files hand no bytes to the page, and clips are too big.
- **A second set of marker tools in the chat's own viewer:** two viewers to keep alike.
