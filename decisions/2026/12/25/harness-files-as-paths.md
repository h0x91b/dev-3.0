# Any other file in a dev3 conversation is a path in the message

## Context

The dev3 harness composer took only PNG, JPEG, GIF and WebP. Every other file was refused, although the agent can read a file from disk and the terminal composer already hands it over as a path.

## Decision

- **A file that is not a picture is uploaded and its path typed into the message** at the caret (`uploadIntoChat` in `src/mainview/harness/HarnessComposer.tsx`), with the upload and the 100 MB limit the rest of the app uses (`uploadOrHostPath` in `src/mainview/utils/droppedFiles.ts`); a dropped file over the limit keeps its host path, as in the other forms. The message format and the host do not change; file contents never travel with the message.
- **No tray card.** The path is ordinary text: the user sees, edits and removes it where it stands, and drafts, stash, queue, edit and history carry it with no second attachment kind.
- **A file stays with the message it was given to**: the draft, the message being edited, or the recalled prompt on show (the draft while a send is in flight). Out of sight, the path waits in that message; an ended edit or browse takes it along, as it does pictures. That chat's Send waits for it.
- **Pictures up to 4 MB stay model input** in the tray. A bigger one was refused before; now it goes as a path like any other file, so the model gets it only through the read tool. The limits on the count and the total size still refuse. A long pasted text stays a chip.

## Risks

- A path is only as durable as the file. The uploads folder is outside the task worktree, so removing a worktree does not delete an upload, but big ones go in the media cleanup; that, or a moved oversized original, leaves a dead path in the history.
- The model reads the file through a tool call, so a format it cannot open stays unread.

## Alternatives considered

- **A tray card that adds the path at send time.** Rejected: hidden text in the message, and every place that carries attachments would need a new kind.
