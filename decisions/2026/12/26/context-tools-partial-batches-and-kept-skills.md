# Context tools: partial batches, a short list, and folds that keep skills

## Context

Over two days, 51 of 171 folds and edits by dev3 Agent were refused, and 98 context lists took 1.29M characters. Three causes were
plain bugs: a fold over a stopped turn was refused for ever, one bad item refused its batch, and no limit was stated anywhere.
Three chats also saw a fold throw out a loaded skill, or send dev3's own skill and the response style again.

## Decision

- **A call without a result is closed.** Only a call and a result that both exist, on two sides of the topic's edge, refuse a fold.
  The refusal names both entries and the `from` or `to` that would work (`splitCall`).
- **Valid edits go in, the others are listed.** A call that changes nothing still carries no `drafts`, which is how the meter tells
  an edit from a refusal. A result dropped beside its own reply is no error.
- **Limits stand in the descriptions, not as schema keywords.** pi answers a schema violation with an error that repeats every
  argument, so a summary one character too long would come back whole.
- **`context_list` aims at 4k characters**: 12 entries and 8 turns (always the first and the last), previews share one budget. The
  meter reads `finishedTokens`, not the turns listed, or a short list would look like nothing is left to clear.
- **The agent's own lists are never offered.** Any edit takes the older ones after its oldest target along (`staleLists`), where the
  cache breaks anyway. The newest stays: the agent may still be working from its ids.
- **A fold leaves skill text in force where it is** (`SkillLifecycle.inForce`): a load stays as its whole exchange, a `/skill:`
  message is kept word for word in the summary, and dev3's own messages and the newest response style stay. `skill_unload` first
  lets one go. Where it cannot stay, inside an earlier folded topic, the receipt says it leaves.

## Risks

- A reply that loaded a skill beside other calls stays with all their results; `context_edit` can still shorten those.
- Clearing old lists adds edits the agent did not ask for. They touch only `context_list` results; the session keeps the originals.

## Alternatives considered

- Say in the receipt that a skill left: the agent then loads it again, a second copy and one more call.
- Clip a long summary to its limit: it would lose words without the agent noticing.
- Clear the newest list too: a second batch of the same cleanup would need a new list.
