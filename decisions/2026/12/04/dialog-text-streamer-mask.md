# Approval dialogs mask all of a sensitive board's text, and fail closed until the boards load

## Context
`decisions/2026/12/03/dialog-subject-streamer-mask.md` blurred the task card in approval dialogs. Other text in the same dialogs still showed in streamer mode: the agent's `--reason` note, the launch request's spawn prompt and tab name, and the merge dialog's branch name, which is usually derived from the task title. The merge offer's notify-only fallback toast named the task with no privacy check. And the sensitive ids reach `sensitive-projects.ts` only after `App.tsx` loads the project list, while pending requests replay on connect at the same time. A dialog replayed before that load rendered with no mask.

## Decision
- `ApprovalReasonNote` takes the target `projectId` and blurs its label and text. `ConfirmDialog` passes `info.projectId`; the launch modal passes `request.projectId`.
- The launch modal blurs the spawn prompt and the tab line with the same mask as its card.
- `ConfirmDialog` blurs the outcome card's status value, the merge dialog's branch name.
- `offerMergeCompletion` skips the notify-only toast when `isProjectSilencedForDisplay(projectId)` holds, and returns `suppressed`, like every other toast for a sensitive board.
- `maskClass(id)` fails closed: in streamer mode it returns the blur class for any project id until the sensitive ids are first published. `App.tsx` publishes only after the first project load, because the empty initial list would otherwise count as published. The mask is reactive, so it clears as soon as the list arrives.

## Risks
- In streamer mode, every id-keyed mask blurs for the short time before the first project load, on any board. Accepted: a blur that clears is cheaper than a leak.
- `isLocked` and `isProjectSilencedForDisplay` do not fail closed. `isLocked` gates navigation, and the startup route restore runs before the ids publish, so failing closed would refuse it. A toast dropped by a fail-closed silence check would never come back. A toast for a sensitive board that arrives before the first load can still show.
- If the project list never loads, id-keyed masks stay on in streamer mode until it does.
- The reason note's label names the requesting task. It is blurred with the target board's mask; a requester on a sensitive board asking about an open board stays readable, as with the requester line (h0x91b/dev-3.0#2490).
- The global sidebar rows (`ActiveTaskRow.tsx`) still show a sensitive board's task titles. That is outside the dialogs and is left for its own change.

## Alternatives considered
- Hide the dialog until the project list loads: an agent blocked on an answer would wait on an unrelated load, and a failed load would hide the request.
- Fail closed in `isProjectSilencedForDisplay` as well: it drops toasts and badges for good, so a normal board would lose them at every startup in streamer mode.
