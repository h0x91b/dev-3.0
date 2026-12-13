# The agent decides completion after a watched PR merges

## Context

`hold-merge-offer-for-pr-watch` kept dev3 as the single owner of the "complete the task?" offer: the merged notice told the agent to wrap up and not request completion, and dev3 showed the offer about 30 seconds after the agent took the notice. Many tasks do not end at the merge: the same session rolls out an artifact, runs post-deploy checks or monitors. The offer then interrupted live work, and the agent was told not to touch completion at all.

## Decision

When the merged PR covers the worktree head and the user has not switched merge suggestions off or set manual completion, the merged notice (`"agent-decides"` in `src/shared/agent-message-envelope.ts`) leaves completion to the agent: finish whatever remains after the merge, then request completion with `dev3 task move --status completed` (the user's approval dialog). The hold from the earlier record still covers the gap between merge and delivery. Once the agent's prompt-submit hook proves the notice arrived, `releaseMergeOfferHoldOnSubmission` (`src/bun/pr-watch-runner.ts`) dispatches `mergePromptDismissed` for the checked-out head, so no offer path (`checkMergedBranches`, `reportTaskPrStatus`, `prepareMergeCompletionPrompt`, `listPendingMergeOffers`) raises it for that head. The dismissal is persisted, so an app restart does not bring the offer back.

## Risks

Completion now depends on the agent asking; an agent that forgets leaves the card in review, where the user can still complete it by hand. A notice that never provably arrives (no prompt-submit hook, dead pane, dev3-harness inbox) still falls back to dev3's own offer after 10 minutes, as before. A later merge of a new head is a new fingerprint and is judged afresh.

## Alternatives considered

Keeping dev3's offer and only lengthening the hold: any timer guesses wrong for a rollout that takes hours. Dismissing on accepted delivery instead of on proof: `sendMessageImmediately` often only queues, so a stuck pane would silently lose the offer. Asking the agent through the dev3 skill alone: the merged notice already reaches exactly the agents this applies to, at the moment it matters, without growing the capped protocol body.
