# The agent keeps the user's words by age, not all of them

## Context

The cleanup texts told dev3 Agent to keep every user instruction word for word. A coordinator chat one week old carried about 46k tokens of old messages inside its folded topics, most of them finished. The user decided on 2026-12-28: the last couple of hours and everything unfinished stay word for word; older, finished talk becomes a summary with his decisions and standing rules, in his words where the wording matters.

## Decision

- **Texts** (`CLEANUP_POLICY` and `context_fold` in `src/bun/harness/context-edit.ts`): the rule above, and that an active instruction, an unanswered request or an approval with its scope is never lost or changed. The texts are no longer than before.
- **Age:** `context_list` shows how old each finished turn is, by its last message; a folded topic counts as old as the newest message it covers. The agent had no other way to tell: old meter lines leave with an edit.
- **Folding again:** a folded topic was already foldable, alone or with later turns. But a message in `keep` that an earlier fold had taken was dropped without a word, since only messages still visible were copied. It is now copied from the stored original, with its block folds. The result names the messages that are no longer word for word.

## Risks

The agent judges what is finished, so a summary can miss something. The result names what left, and `context_read` reads the original back until a compaction takes it out of reach.

## Alternatives considered

- The host drops kept messages by age: it cannot tell a finished instruction from an active one.
- Refusing a fold that drops kept messages: that is the growth this change removes.
