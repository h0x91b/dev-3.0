# Approval dialogs mask all of a sensitive board's text, and fail closed without a project list

## Context
`decisions/2026/12/03/dialog-subject-streamer-mask.md` blurred the task card in approval dialogs. Other text in the same dialogs still showed in streamer mode: the agent's `--reason` note, the launch request's spawn prompt and tab name, and the merge dialog's branch name, which is usually derived from the task title. The launch modal's "Asked by task" line and the secret request dialog's task title and command showed too. The merge offer's notify-only fallback toast named the task with no privacy check. The sensitive ids reach `sensitive-projects.ts` from the loaded project list. The dialog hosts mount only after the bootstrap loading screen clears, so on a successful load the ids are already published when a request replays. On a failed `getProjects`, the loading screen still clears and the hosts replay pending requests, but no ids exist, so a sensitive board's dialog rendered in the clear.

## Decision
- `ApprovalReasonNote` takes the target `projectId` and blurs its label and text. `ConfirmDialog` passes `info.projectId`; the launch modal passes `request.projectId`.
- The launch modal blurs the "Asked by task" line, the spawn prompt and the tab line with the same mask as its card. `SecretRequestModal` blurs its task title and command.
- `ConfirmDialog` blurs the outcome card's status value, the merge dialog's branch name.
- `offerMergeCompletion` skips the notify-only toast when `isProjectSilencedForDisplay(projectId)` holds, and returns `suppressed`, like every other toast for a sensitive board.
- `maskClass(id)` fails closed: in streamer mode it returns the blur class for any project id until the sensitive ids are first published. Every successful `getProjects` publishes: the initial `loadProjects` and the dashboard refresh, which is the retry after a failed load. The `state.projects` effect republishes only once a list has published. A failed load publishes nothing, so id-keyed masks stay on until a later fetch succeeds. The mask is reactive, so it clears as soon as a list arrives.

## Risks
- In streamer mode with a failed project load, every id-keyed mask blurs, on any board. Accepted: without the list there is no way to tell which boards are safe.
- `isLocked` and `isProjectSilencedForDisplay` do not fail closed. `isLocked` gates navigation, so failing closed would lock every board after a failed load. A toast dropped by a fail-closed silence check would never come back. A toast for a sensitive board that arrives while no list has loaded can still show.
- The reason note's label and the launch modal's requester line name the requesting task. They are blurred with the target board's mask. A requester on a sensitive board asking about an open board stays readable; the cross-board requester is h0x91b/dev-3.0#2490's.
- The global sidebar rows (`ActiveTaskRow.tsx`) still show a sensitive board's task titles. That is outside the dialogs and is left for its own change. `TaskCompletionStrip` renders the reason note without a project id; it lives inside the task view, which a locked board cannot open.

## Alternatives considered
- Hide the dialog while no project list has loaded: a failed load would hide a request an agent is blocked on.
- Fail closed in `isProjectSilencedForDisplay` as well: it drops toasts and badges for good, so a normal board would lose them after a failed load in streamer mode.
