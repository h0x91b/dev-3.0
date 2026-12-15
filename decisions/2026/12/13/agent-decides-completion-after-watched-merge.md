# The agent decides completion after a watched PR merges

## Context

`hold-merge-offer-for-pr-watch` kept dev3 as the single owner of the "complete the task?" offer: the merged notice told the agent to wrap up and not request completion, and dev3 showed the offer about 30 seconds after the agent took the notice. Many tasks do not end at the merge: the same session rolls out an artifact, runs post-deploy checks or monitors. The offer then interrupted live work, and the agent was told not to touch completion at all.

## Decision

When the merged PR covers the worktree head, the user has not switched merge suggestions off or set manual completion, and the notice goes to a pane whose harness reports prompt submissions (`hooksReportPromptSubmissions` on the agent adapter), the merged notice (`"agent-decides"` in `src/shared/agent-message-envelope.ts`) leaves completion to the agent: finish whatever remains after the merge, then request completion with `dev3 task move --status completed` (the user's approval dialog). dev3 fingerprints the checked-out head at delivery and keeps it in the hold. Once the agent's prompt-submit hook proves the notice arrived, `releaseMergeOfferHoldOnSubmission` (`src/bun/pr-watch-runner.ts`) dispatches `mergePromptDismissed` for that head, so no offer path (`checkMergedBranches`, `reportTaskPrStatus`, `prepareMergeCompletionPrompt`, `listPendingMergeOffers`) raises it. The dismissal is persisted, so an app restart does not bring the offer back. Every other receiver (the dev3-harness inbox, gemini, opencode, a custom command, and agy, whose hook reports a submission without its text) gets the old `"offered"` notice, so no notice promises something dev3 will not do. The mode is one per task: when several panes are told of the merge, the agents decide only if every one of them can prove receipt, and the hold keeps each pane's notice text so a proof from any pane counts.

## Risks

Completion now depends on the agent asking; an agent that forgets leaves the card in review, where the user can still complete it by hand. A notice that is accepted but only typed after the 10-minute hold expired meets dev3's own offer already shown; its late proof still dismisses that offer if it is unanswered. Work committed between delivery and proof is a new head, judged afresh by the next merge.

## Alternatives considered

Keeping dev3's offer and only lengthening the hold: any timer guesses wrong for a rollout that takes hours. Dismissing on accepted delivery instead of on proof: `sendMessageImmediately` often only queues, so a stuck pane would silently lose the offer. Telling every receiver to decide: a receiver that cannot prove arrival always meets the 10-minute fallback offer, so its notice would contradict what dev3 does. Asking the agent through the dev3 skill alone: the merged notice already reaches exactly the agents this applies to, at the moment it matters, without growing the capped protocol body.
