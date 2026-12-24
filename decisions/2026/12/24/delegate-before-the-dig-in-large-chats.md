# Large chats: say it before the dig, and name the work instead of counting searches

Supersedes the rule and the single threshold of `delegate-digging-to-subagents.md`; what counts as digging and how the hint is stored stay as there.

## Context

24 live runs on Claude Opus 5.6 started no subagent, with the old or the new text. The rule counted searches, but the model packs ten into one step. The hint came once the reading was done. The tasks were small (11k to 41k tokens) and the chats empty, so doing it alone was a fair choice. The case that matters is a long dig in a chat of several hundred thousand tokens.

## Decision

- **Rule**: names five kinds of work, and tests the expected output (about 10k tokens, only the conclusion needed) instead of the number of searches. The exceptions stay: one command answers it, or the agent will edit those files.
- **Start of a turn**: from `LARGE_CHAT` (150k tokens by the provider's last reading, which on Claude is about a third above dev3's own count) the first call's meter line says that the chat is large and that digs go to a subagent. It has its own stamp field (`largeChat`), so it does not use up the later hint. A failed first call took its line with it, so its retry says it again. A turn that grows past the limit midway says it from the next turn on.
- **Hint during the dig**: 20k tokens in a small chat, 10k from `LARGE_CHAT` on.

## Why these numbers

- A cached token costs about a tenth of a fresh one. Sending 150k again costs as much as 15k fresh tokens, on every call. A subagent costs about 8k to start and about 2k for its brief and its answer.
- So in a large chat one saved call of the main agent pays for a subagent, and 10k is the least a dig must be worth. Below 100k the same sum does not hold.
- Two steps instead of a curve: a formula would claim a precision nobody measured.

## Risks

- The numbers come from arithmetic and few runs, not from real chats.
- A turn that an agent message or a subagent's result starts carries the phrase too: digs are asked for there as well.
- Tests prove that the text arrives, not that a model follows it.

## Alternatives considered

- **The phrase on every call**: noise, and it is paid for on each one.
- **The phrase in the system prompt**: it cannot know the size of the chat without breaking the cache.
- **"Always use subagents"**: slower and dearer for a question one command answers.
