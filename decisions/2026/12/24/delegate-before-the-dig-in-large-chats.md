# Large chats: say it before the dig, and name the work instead of counting searches

Supersedes the rule and the single threshold of `delegate-digging-to-subagents.md`; what counts as digging and how the hint is stored stay as there.

## Context

24 live runs on Claude Opus 5.6 started no subagent, with the old or the new text. The rule counted searches, but the model packs ten into one step. The hint came once the reading was done. The tasks were small (11k to 41k tokens) and the chats empty, so doing it alone was a fair choice. The case that matters is a long dig in a chat of several hundred thousand tokens.

## Decision

- **Rule**: names five kinds of work, and tests the expected output (about 10k tokens, only the conclusion needed) instead of the number of searches. The exceptions stay: one command answers it, or the agent will edit those files.
- **Start of a turn**: from `LARGE_CHAT` (150k tokens by the provider's last reading, which on Claude can be 40% above dev3's own count: 196k against 138k in the live runs) the first call's meter line says that the chat is large and that digs go to a subagent. It has its own stamp field (`largeChat`), so it does not use up the later hint. A failed first call took its line with it, so its retry says it again. A turn that grows past the limit midway says it from the next turn on.
- **Hint during the dig**: 20k tokens in a small chat, 10k from `LARGE_CHAT` on.

## Why these numbers

- A cached token costs about a tenth of a fresh one. Sending 150k again costs as much as 15k fresh tokens, on every call. A subagent costs about 8k to start and about 2k for its brief and its answer.
- So in a large chat one saved call of the main agent pays for a subagent, and 10k is the least a dig must be worth. Below 100k the same sum does not hold.
- Two steps instead of a curve: a formula would claim a precision nobody measured.

## What live runs showed

Claude Opus 5.6 in a chat of about 196k tokens, each task once per text.

| Task | Subagents, old / new | Main growth | Total tokens | Seconds |
|---|---|---|---|---|
| 16 transcripts | 0 / 1 | 17.6k / 8.2k | 0.61M / 1.19M | 20 / 67 |
| 24 runbooks | 4 / 1 | 20.3k / 8.3k | 1.11M / 0.87M | 60 / 53 |
| Trace across the code | 2 / 1 | 37.3k / 20.3k | 3.83M / 2.60M | 180 / 191 |
| One constant | 0 / 0 | 0.6k / 0.6k | 0.39M / 0.39M | 5 / 7 |

- Every answer was right. In four more runs that ended once the choice was made, the transcripts went to a subagent in 2 of 2 with the new text and 1 of 2 with the old one.
- The old text delegates in a large chat too. The new one does it every time, before the first look, and with fewer subagents.
- Where the agent can filter the text well by itself, delegating is dearer and slower: the transcripts.

## Risks

- The numbers come from arithmetic and few runs, not from real chats.
- A turn that an agent message starts carries the phrase too, since digs are asked for there as well. One that only brings a subagent's or a command's result does not.
- The live runs compared both changes together, so they do not say which of the two did the work, and the 10k hint never came up in them.
- Tests prove that the text arrives, not that a model follows it.

## Alternatives considered

- **The phrase on every call**: noise, and it is paid for on each one.
- **The phrase in the system prompt**: it cannot know the size of the chat without breaking the cache.
- **"Always use subagents"**: slower and dearer for a question one command answers.
