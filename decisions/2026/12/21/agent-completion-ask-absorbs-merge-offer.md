# An agent's completion ask absorbs the task's merge offer

## Context

Users kept getting two different completion dialogs in a row for one task: the agent's "complete this task?" ask and dev3's own "the branch is in the base branch" offer. Earlier fixes covered parts of it: `hold-merge-offer-for-pr-watch` and `agent-decides-completion-after-watched-merge` keep the merge offer back while a watching agent handles the merge, and the On the task bar answers both offers with one Keep open (`keepTaskOpen`). In the default Dialog style each offer still opened its own `confirm()`, queued one after the other, so declining the agent ("Keep session") brought up the merge dialog for the same task right away.

## Investigation

`parkWhileAsking` (`src/bun/cli-socket/approvals.ts`) moves a working task into Has Questions while its agent waits for the answer, and `user-questions` is one of `MERGE_COMPLETE_ELIGIBLE_STATUSES`. So the agent's own ask made its task eligible for the merge poller (`checkMergedBranches`), the PR poll (`reportTaskPrStatus`) and the info panel (`prepareMergeCompletionPrompt`), and `branchMerged` was pushed beside `agentCompletionRequested`. The renderer store (`src/mainview/completion-offers.ts`) deduplicated per kind only, so one merge and one agent offer per task were both live. Reproduced in `rpc-handlers.test.ts` ("a pending agent completion ask absorbs the merge offer": the poller pushed for the asking task) and in the dialog host tests, before the fix.

## Decision

The agent's ask is the one question, because a CLI waits on it and it carries the requester and reason. On the host, `completionAskAbsorbsMergeOffer` (`src/bun/agent-requests.ts`) is true while a `complete` request is pending or was just approved. The executor checks it synchronously before pushing `branchMerged` (the prompt is still saved unanswered and reserved), `prepareMergeCompletionPrompt` answers `shouldPrompt: false` even when forced, and `listPendingMergeOffers` skips the task. When the user declines (not when a request goes stale), `dismissUnansweredMergePrompt` (`src/bun/lifecycle/activities.ts`) dismisses the saved prompt, which also closes it on every client through `mergePromptResolved`. In the renderer, `holdMergeOffersForAgentAsk` registers every agent completion ask, single or batched, from `App.tsx`: an open or queued merge offer for that task is withdrawn unanswered (resolves `null`, so nothing is dismissed and nothing completes) and a new one is refused until `agentRequestResolved` ends the ask; a replay on reconnect drops asks the host no longer lists (`retainAgentAsks`).

## Risks

A merge dev3 first sees after the user declined is its own event and asks. The dismissal runs before the CLI hears the decline, so a slow disk read delays that answer; a failure is logged and the CLI still gets its answer, and the saved prompt then asks again once its reservation expires (1 h) or after a restart. An approved ask whose completion then failed keeps merge offers away for the 15-minute outcome window. Cancel asks absorb nothing: they ask a different question.

## Alternatives considered

Hiding the second modal in `ConfirmHost`: still two decisions, the hidden offer would reappear after the answer, and the batch dialog shows agent asks outside it. Only gating the host: an offer already on screen when the agent asks, and the info panel's request in flight, would still stack. Not parking a task whose branch is merged: the parked state is what tells the board an agent waits, and the merge poller is not the only producer.
