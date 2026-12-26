# Skill lifecycle in the dev3 Agent: append a body once, evict it only with another cut

> **Partly superseded by `decisions/2026/12/26/context-tools-partial-batches-and-kept-skills.md`:** `context_fold` leaves the text of skills in force where it is, so a fold no longer evicts or restores them.

> **Extended by `decisions/2026/12/24/ui-blocks-catalog-always-in-context.md`:** one skill of dev3's own, `dev3-ui-blocks`, loads by itself, comes back after a cut without a pin, and loads again when its text changes.

> **Partly superseded by `decisions/2026/12/22/harness-context-choices.md`:** an Unload the user clicks in the Context tab evicts the text with their next message. The agent's own `skill_unload` still waits for a cut, as below.

## Context

A dev3 Agent chat runs for days, and its cost rests on the provider's prompt cache, which holds only while each request starts with the previous one. The agent had no way to load a skill except `read`, so it re-read skills it still had, trusted a summary that merely named one, and could not let one go.

## Investigation

A request is the system prompt, the tool schemas, then the session's projection. A change to either of the first two is a full miss. A `context_edit` re-sends everything after its target. pi expands `/skill:name` into a `<skill …>` block inside the user's message, and a compaction summary may claim a skill is loaded when its text is gone.

## Decision

`src/bun/harness/skill-lifecycle.ts` adds `skill_load`, `skill_unload` and `skill_status`, for the main agent only, over the catalog the turn already resolved. It adds no path input and no new skill source.

- **Load** appends the body as the tool's own result, in pi's `<skill>` form. If the exact current text is visible already (an earlier load, a whole `read`, the user's `/skill`), the result is a one-line receipt.
- **State is replayed** from the branch and checked against the projection pi sends. Only a tool result's `details` can pin or unload; no text can. So a restart, a retry, an edited message or a fold needs no separate bookkeeping.
- **Unload is logical** and says so: the text stays and counts. It leaves with the agent's next `context_edit` or `context_fold`, only if it lies after that batch's oldest edit, so the cut never moves earlier. User messages, other tools' output and the latest step are never touched. A reload before that costs one line and keeps the copy.
- **Pins** come back once per cut, appended where the context was cut: at the same boundary for a fold, with the next run after `/compact`, and as a steer with the response style after pi's own compaction inside a run. All pins share 16k tokens or 10% of the window, first named first.
- **Nothing changed loads by itself.** A pinned file that changed, became user-only, left the catalog or no longer fits is named once and not restored.

## Risks

- Existing chats miss the cache once on upgrade: the three schemas and four prompt lines add about 2.2 KB to every request, cached afterwards.
- A file changed while its old copy is still visible is reported only by `skill_status` or the next load. Reverting it loads the old text again, since the newest visible copy decides.
- A parallel `read` and `skill_load` of one skill in the same message can add two copies.
- A restored copy is dev3's own message, so after an unload only a fold or a compaction removes it.
- Recognizing a `/skill` block, by the file path in it, depends on pi's format; the `skill-lifecycle` contract scenario fails if it changes.

## Alternatives considered

- Bodies in the system prompt: every load and unload is a full miss.
- Injecting loaded bodies into each request: re-sends them and changes the prefix on each call.
- Evicting at unload: re-sends all that follows the body, usually more than the body itself.
