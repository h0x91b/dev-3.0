# Approval dialogs mask all of a sensitive board's text, and fail closed without a project list

## Context
`decisions/2026/12/03/dialog-subject-streamer-mask.md` blurred the task card in approval dialogs and the agent's `--reason` note in confirm dialogs. Other text in the same dialogs still showed in streamer mode: the launch request's reason note, spawn prompt and tab name, and the merge dialog's branch name, which is usually derived from the task title. The launch modal's "Asked by task" line and the secret request dialog's task title and command showed too. The merge offer's notify-only fallback toast named the task with no privacy check. The sensitive ids reach `sensitive-projects.ts` from the loaded project list. The dialog hosts mount only after the bootstrap loading screen clears, so on a successful load the ids are already published when a request replays. On a failed `getProjects`, the loading screen still clears and the hosts replay pending requests, but no ids exist. h0x91b/dev-3.0#2504 made `isProjectMaskedForDisplay` fail closed for that case; the id-keyed `maskClass` still rendered the text in the clear.

## Decision
- The launch modal blurs the spawn prompt and the tab line with the same mask as its card. `SecretRequestModal` blurs its task title, its command and the "Secret for <ENV>" label: the agent picks the variable name, and it can echo the project's wording.
- The `agentLaunchRequested` push carries `requesterProjectId`, the asking task's board. The launch modal blurs the "Asked by task" line and the reason note when either the target board or the asker's board is sensitive. A task on a sensitive board that asks to start a task on an open board no longer shows its title and reason. An external sender (`--as-sender`) has no board, so only the target's mask applies.
- `ConfirmDialog` blurs the outcome card's status value, the merge dialog's branch name.
- `offerMergeCompletion` skips the notify-only toast when `isProjectSilencedForDisplay(projectId)` holds, and returns `suppressed`, like every other toast for a sensitive board.
- `maskClass(id)` fails closed: in streamer mode it returns the blur class for any project id until a project list has loaded. An empty id names no board and is not masked, the same verdict as `isLocked`. It reads the load flag that h0x91b/dev-3.0#2504 added for `isProjectMaskedForDisplay`, so a failed load keeps id-keyed masks on until a later `getProjects` succeeds, the dashboard refresh included. A change of that flag alone re-renders the hook, so the mask clears as soon as a list arrives.

## Risks
- In streamer mode with a failed project load, every id-keyed mask blurs, on any board. Accepted: without the list there is no way to tell which boards are safe.
- `isLocked` and `isProjectSilencedForDisplay` do not fail closed. `isLocked` gates navigation, so failing closed would lock every board after a failed load. A toast dropped by a fail-closed silence check would never come back. A toast for a sensitive board that arrives while no list has loaded can still show.
- The global sidebar rows (`ActiveTaskRow.tsx`) still show a sensitive board's task titles. That is outside the dialogs and is left for its own change. `TaskCompletionStrip` renders the reason note without a project id; it lives inside the task view, which a locked board cannot open.

## Alternatives considered
- Hide the dialog while no project list has loaded: a failed load would hide a request an agent is blocked on.
- Fail closed in `isProjectSilencedForDisplay` as well: it drops toasts and badges for good, so a normal board would lose them after a failed load in streamer mode.
