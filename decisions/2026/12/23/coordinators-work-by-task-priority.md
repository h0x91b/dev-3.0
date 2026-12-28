# Coordinators work by task priority, from one text in the brief and the native system prompt

> Added to on 2026-12-28 by `decisions/2026/12/28/a-real-coordinator-from-the-first-screen.md`: the whole brief is now in the native system prompt on every turn, so the priority rules are no longer added on their own.

## Context
The user asked for every shipped coordinator prompt to follow task priority: urgent tasks first, through production, with follow-up that gets closer as priority rises. The brief only said that priority is the user's call, and its reminder rule and the reply command dev3 prints for a coordinator both suggested a fixed 1h.

## Investigation
- **Fresh, promoted, printed, skill:** all of them read `COORDINATOR_PROMPT` or its gitless twin, which had 3 characters left under the cap.
- **Migrated to dev3 Agent:** the new chat gets a model-written summary of the terminal conversation, never the brief itself. A compaction can drop the brief from any dev3 Agent chat.
- **The `<dev3-board>` block is no carrier for terminals.** On tmux a trailer over what one read has left (about 1 KB) is dropped whole (`src/bun/agent-prompt.ts`), so more text there means fewer boards.
- **Priority is visible:** the board block, its deltas, `dev3 tasks list` and `task show` print it, a missing one as P3. **Task Watch does not:** `TaskWatchItem`, its list, digest and wake carry no priority and order by age.

## Decision
- `COORDINATOR_PRIORITY_RULES` (`src/shared/types/prompts.ts`) is the only copy. Both built-in briefs contain it, and `src/bun/harness-turn-context.ts` appends it to the protocol of the one dev3 Agent conversation that speaks for a coordinator task, on every turn. A brief the user wrote in Settings or the project governs alone, so nothing is added to it.
- Follow-up times are defaults for `--remind-me-in` and `--next-check`: 5, 10, 15, 30 and 60 minutes for P0 to P4. A raise moves the task's one next check, since a sent reply reminder cannot be re-timed without writing to the child again. The rules say nothing on how a reminder ends.
- The slot in the coordinator's reply command is `<duration|never>`, still refused when pasted unfilled.
- The cap did not move. The brief gave up sentences the shared protocol says too (task and PR names, blanket holds, late launch approval, edited descriptions, the id of a variant); `preset-prompt.test.ts` fails if one leaves the protocol. It still says in one line that authorized work arms auto-merge where the base requires checks, and otherwise waits for green. It also lost one repeated variant clause and the advice to put shared wording in the source.

## Risks
- A terminal coordinator that already runs keeps its saved brief until `/dev3-coordinator` prints the current one. Its description is never rewritten.
- A lean launch has some of the dropped sentences only in the full protocol file, which it is told to read before messaging or launching.
- A next check wakes a coordinator only with `dev3 task watch notify on`; the command says so when it is off.
- A fresh dev3 Agent coordinator has the text twice, about 650 characters.
- The rules are prose: tests prove delivery and visibility, not what a model does with them. One isolated `claude -p` run of the whole brief on Fable 5.1 was not refused; it answered the P0's blocker first, pulled a raised task's check forward and asked before a release.

## Alternatives considered
- **Put the rules in the board block.** Reaches running terminals in theory, and costs them the board in practice.
- **Put them in the shared protocol.** Ordinary agents would carry them, and it is close to its own cap.
- **Append the whole brief to the native system prompt.** Fixes more than priority for a migrated coordinator, at 6 700 characters a chat. A separate decision.
- **Rewrite saved descriptions at startup.** Edits user data.
