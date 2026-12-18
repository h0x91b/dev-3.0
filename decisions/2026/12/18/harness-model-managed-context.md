# The dev3 harness agent edits its own context through pi's context_edit entries

## Context

H10 (roadmap, FreeHand lessons): the agent should see what its context holds and free space itself, before pi's automatic compaction summarises everything. The design note agreed with the coordinator splits it into H10a (the tools), H10b (soft and hard limits, a `compact` tool) and H10c (UI and Settings). This record covers H10a.

## Investigation

pi 1.7.0 stores a `context_edit` entry `{targetId, replacement}`: `null` drops the target, `{content}` replaces it (`SessionManager.appendContextEdit`). The file stays append-only, but the projection rewrites the target in place (`projectContextEntry`), so every edit changes the request from its target on: one provider cache break per edit, which no design avoids. pi pairs nothing: dropping a reply but not its tool results leaves orphan results. An extension commits entries safely through boundary hooks: a `turn_end` handler returns `{entries}` and pi appends them with a correct parent chain before the next model call. The transcript ignores `context_edit`, so the user's history is untouched.

## Decision

`src/bun/harness/context-edit.ts`, loaded for every top-level turn (not for subagents) just before the meter:
- `context_list` returns the editable entries, the largest up to a limit and then oldest first, as `[id] kind · ~tokens · preview`, with a note that an edit re-sends everything after its oldest target.
- `context_edit` validates a batch all or nothing (`planContextEdits`) and queues it; the `turn_end` handler commits the queue. The rules: never a user message (no setting, coordinator ruling); nothing from the latest user message on; no edit on an entry already dropped, replaced or queued; a reply can only be dropped, with its tool results, and is never replaced, thinking included; a tool result can be replaced with shorter text but not dropped alone.
- Both tools are ungated in approval mode, by source (`<inline:dev3-context>`): they change what the model is sent, never a file.
- The contract scenario `context-edit` proves the commit timing, the in-place replacement with every other message byte-identical, a refused stacked edit, a whole-exchange drop, and the raw history in the transcript.

## Risks

Token counts are chars / 4: they rank and size, and are never billed. The meter's context number reads the last reply's usage, so it overstates for one call after an edit; H10b's soft limit has to allow for that. A tool result replaced earlier blocks dropping its whole exchange, by the no-stacking rule.

## Alternatives considered

Markup in the reply that dev3 parses: fragile, and invisible to the provider's tool schema. Ids in every meter line: about 10 tokens per entry in every later request. Inline `[id]` tags in content: they would touch assistant messages, and signed thinking blocks must not be touched. Appending entries from the tool itself, mid-run: the boundary hook is pi's supported path and commits once per call.
