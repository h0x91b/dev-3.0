# Streamer mode masks a private asker in approval dialogs

## Context
An approval dialog asked by another task names that task and its board (`decisions/2026/12/01/cross-task-approval-dialog-copy.md`). When the asking task's board is sensitive and streamer mode is on, its name and title showed unmasked in the dialog title and body, the completion bar, the bell and the toast. `announceCompletionOffer` checked only the target's project.

## Decision
The requester carries its board's id (`ApprovalRequester.projectId`, also in the replay lists). `maskSilencedRequester` (`src/mainview/utils/approvalRequester.ts`) runs once where the completion and cancellation pushes enter `App.tsx`. If `isProjectSilencedForDisplay` holds for the requester's board, it replaces the requester's title and board name and the `--reason` text and caption title with `••••••`. Every surface reads the masked request, so none can leak on its own. The seq stays: it names no content.

## Alternatives considered
CSS blur (`maskClass`): the dialog title and body, the bell reason and the toast are plain strings, so there is no element to blur. Rendering them as React nodes would change `confirm()`'s API for one caller. Dropping the dialog: an approval must still reach the user, and the target is not private. Keeping the reason text: a private task's agent wrote it, so it can name the same private content; the user turns streamer mode off to read it.

## Risks
The mask is taken when the ask arrives. Turning streamer mode on while the dialog or bar is already up does not mask it, and turning it off does not unmask it. The target's own info card is not masked when the target board is sensitive; that predates this change.
