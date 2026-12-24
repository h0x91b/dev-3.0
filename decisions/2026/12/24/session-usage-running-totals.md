# A dev3 Agent chat's token and cost totals are kept running, not summed from its lines

## Context
After every turn the main thread sums a chat's tokens, cost and context from its session file. The parsed lines of all chats were cached, 150,000 at most, and the chat read longest ago was dropped. With more lines than that open (about 200 mixed chats, or 12 chats of 22 MB) every chat was dropped before its next turn, so each turn read its whole history again: 44-48 % of the main thread at 250 chats.

## Options
- **A larger cap.** Moves the cliff, and memory grows with it; each read still walks every line.
- **Read in the worker.** Takes the work off the main thread but still does all of it, and a chat may change workers.
- **Totals stored on disk.** Also saves the first read after a restart, but adds a file that can disagree with the session file.
- **Running totals in memory** (chosen).

## Decision
`UsageTotals` (`src/bun/harness/usage-totals.ts`) adds each new line once. It counts forward where the old code walked back from the leaf; the rules are the same.

- **The totals are small and stay** for the 10,000 chats read last.
- **An edit of an earlier entry needs that entry's size**, so a chat also keeps 12 bytes per entry (`UsageHistory`), 64 MB over all chats. Past that the chat read longest ago loses only this: its new lines still count, and the next edit of an earlier entry reads its file once more.
- **Another branch** (the user edits a message) reads the file once more: the totals of a branch cannot be taken back.
- **A last line without its line break** counts on a copy of the totals, since it comes again whole.

## Risks
- Costs are floating-point sums and are now added oldest first, so they can differ from the old ones in the last digits.
- The first read of each chat after a start still parses its whole file.
