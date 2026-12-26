# The dev3 harness agent edits its own context through pi's context_edit entries

> **Partly superseded by `decisions/2026/12/26/context-tools-partial-batches-and-kept-skills.md`:** a batch is no longer all or nothing, and `context_list` is much shorter.

Partly superseded on 2026-12-22 by `decisions/2026/12/22/harness-context-projection-after-edits.md`: tokens are no longer counted as chars / 4, and the meter no longer overstates for one call after an edit.

Partly superseded on 2026-12-20 by `decisions/2026/12/20/harness-context-folds.md`: a delimited block inside a user message can now be folded; a whole user message is still never edited.

## Context

H10 (roadmap, FreeHand lessons): the agent should see what its context holds and free space itself, before pi's automatic compaction summarises everything. The design note agreed with the coordinator splits it into H10a (the tools), H10b (soft and hard limits, a `compact` tool) and H10c (UI and Settings). This record covers H10a.

## Investigation

pi 1.7.0 stores a `context_edit` entry `{targetId, replacement}`: `null` drops the target, `{content}` replaces it (`SessionManager.appendContextEdit`). The file stays append-only, but the projection rewrites the target in place (`projectContextEntry`), so every edit changes the request from its target on: one provider cache break per edit, which no design avoids. pi pairs nothing: dropping a reply but not its tool results leaves orphan results. An extension commits entries safely through boundary hooks: a `turn_end` handler returns `{entries}` and pi appends them with a correct parent chain before the next model call. The transcript ignores `context_edit`, so the user's history is untouched. pi itself drops a finished middle step of the current run the same way: a retried attempt that failed is omitted with its tool results as `context_edit` entries (`AgentSession._omitRecoveryAttempt`), and the run goes on. That is the precedent for editing earlier steps of the current turn.

## Decision

`src/bun/harness/context-edit.ts`, loaded for every top-level turn (not for subagents) just before the meter:
- `context_list` returns the editable entries, the largest up to a limit and then oldest first, as `[id] kind · ~tokens · preview`, with a note that an edit re-sends everything after its oldest target.
- `context_edit` validates a batch all or nothing (`planContextEdits`) and queues it; the `turn_end` handler commits the queue. The rules: never a user message (no setting, coordinator ruling); never the model's latest reply, its tool results or anything after it, while finished earlier steps of the current turn are editable (review 2686 W2: a dev3 task is often one prompt and a long tool loop, which the first rule, "nothing since the latest user message", left with nothing to edit); no edit on an entry already dropped, replaced or queued, except that a drop of an exchange may take a result already replaced (N3); a reply can only be dropped, with its tool results, and is never replaced, thinking included; a tool result can be replaced with shorter text but not dropped alone.
- Both tools are ungated in approval mode, by source (`<inline:dev3-context>`): they change what the model is sent, never a file. A context tool parked beside a gated call is not run when the user approves the batch (`runsOnlyInItsTurn` in `runApproved`): the approved batch runs before the next run starts, which resets the queue, so the edit would be reported as done and lost. The model is told to call it again (W1).
- The contract scenario `context-edit` proves the commit timing, the in-place replacement with every other message and meter line byte-identical, a refused edit, a drop over a replacement, a whole-exchange drop (only its own meter line goes), an edit of a finished step in one prompt's tool loop, the parked path, a stop during a sibling call (the queue still commits), and the raw history in the transcript.

## Risks

Token counts are chars / 4: they rank and size, and are never billed. The meter's context number reads the last reply's usage, so it overstates for one call after an edit; H10b's soft limit has to allow for that. Dropping a finished middle step of the current turn is unverified against the real providers: the fake endpoint accepts anything. Anthropic's constraint concerns the thinking of the last assistant message in a tool loop, which stays protected, and pi's retry omission sends the same shape. Whether Anthropic and OpenAI accept a dropped middle step with interleaved thinking still needs a check on a real account. On managed-effort Anthropic models pi sends `block_binding: { prefix_mismatch_behavior: "drop_block" }` (pi-ai `anthropic-messages.js`), so after an edit the provider silently discards the thinking of every later reply whose prefix changed. Signed blocks are never rewritten, but that thinking is gone from the model's context, which is a reason for H10b to favour rare, batched edits over frequent small ones.

## Alternatives considered

Markup in the reply that dev3 parses: fragile, and invisible to the provider's tool schema. Ids in every meter line: about 10 tokens per entry in every later request. Inline `[id]` tags in content: they would touch assistant messages, and signed thinking blocks must not be touched. Appending entries from the tool itself, mid-run: the boundary hook is pi's supported path and commits once per call.
