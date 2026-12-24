# Claude on a 1M window: cleanup from 550k to 100k, compaction at 600k

## Context

The user set absolute defaults for Claude in dev3 Agent, on every provider that serves it with a 1,000,000-token window: clean down to 100,000, clean up from 550,000, compact at 600,000, request ceiling 1,000,000. Before, the percents gave 400,000 / 800,000 / 950,000 / 1,000,000.

## Decision

- **One more family** in `MODEL_FAMILY_LIMITS` (`src/shared/harness-context-limits.ts`): model ids containing "claude", window of at least 1,000,000 (`minWindow`). The worker, the popover, the usage meter, Settings and the agent's own meter line already read that table.
- **A smaller Claude window keeps the percents** (80 / 40 / 95 with pi's 16,384 reserve): 80,000 / 160,000 / 183,616 on 200k. That is every 200k listing: Haiku 4.5, Opus 4.5, Opus 4.1 and most of Sonnet 4.5.
- **Saved values win.** Order: token limits from the chat (own, then shared), a model override, the account's percents, then these defaults. The account's percents come before this family (`accountFirst`), unlike GPT Astra's: Claude ran on them until now, and the user ruled that a saved value is not overwritten.
- **Reaching 600,000 compacts** (`atHard`), and `guardRequestSize` runs for this family too: a new message that would take the context past 600,000 is preceded by the compaction, and nothing over 983,616 tokens is sent. The same as for limits saved in the chat.
- **Compaction stays one request** to the chat's model. The part-by-part summary is for windows a provider may not honour.
- **Settings** names the default in one line, not a row per model: an account can list dozens of Claude models. Reset shows whenever the account has values, also when they equal 80 / 95, since those now differ from having none.

## Risks

- With percents saved in Settings, Reset in the chat's popover gives those percents, not the four numbers: it clears token limits only. The popover says so then ("From this account's settings") and links to Settings → Accounts. Reset in Settings clears the percents.
- An open chat above 550,000 starts a cleanup with its next message, and one at 600,000 or more is compacted first.
- 0.55 + 0.05 is 0.6000000000000001 in floating point, so the 5-point gap moved the limit and 600,000 did not compact. `contextLimits` now allows for that; the `claude-limits` scenario fails without it.
- Tested on a fake Anthropic API with a key and with a subscription token. Bedrock shares the code after model lookup and was checked by model id only.

## Alternatives considered

- **Percents for Claude (55 / 10 / 60).** Wrong on 200k: a cleanup down to 20,000 is less than the instructions and tools take.
- **Writing the four numbers as a shared set.** It would apply to every other model and look like the user's own choice.
