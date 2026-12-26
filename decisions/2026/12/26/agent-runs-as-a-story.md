# An agent's run is a story, one line per step

## Context

A thought used to end a tool step, so a model that thinks every round drew "Thought for 12s" and "2 tool calls" again for each round. Ten rounds took a full screen and none of its lines said what was done. The user asked for something to read.

## Investigation

99 saved chats, 4,715 stretches between two things the agent said. 34% have one step, 5% have ten or more, the longest 123. 93% of thoughts carry text. The first sentence has a median of 94 characters with Claude, and with GPT it is a ready title of about 24. 93% of shell commands are longer than 120 characters, so a command's first line is a weak label.

## Decision

- **One run.** `mergedRuns` (`src/mainview/harness/transcript-rows.ts`) joins everything the agent thought and did between two things it said, over any number of stored messages. An answer keeps its own row; only the work before its first word joins the run. A question, a generated picture, an offer, an approval record, a model change or a failed reply still ends it.
- **One line per step** (`RunStory.tsx`): the first sentence of the step's own thought, as plain text and unchanged, with the files or commands beside it. A round without a thought, or with an empty or redacted one, says what it did ("Read 1 file, searched once"). `bashKind` names a shell command only when every part of it is of one kind; otherwise it is "a command".
- **The last five steps stay**, earlier ones roll into "7 earlier steps". The counter counts what is loaded, and its time is left out when any of its steps has none on record.
- **Never in a fold** (`staysInSight`): a call that failed, waits, was held back or cut short, a change, a background command, a subagent. Several changes of one file are one line with their sum.
- **Every call starts folded and nothing opens or folds by itself** (user, 2026-12-26). This replaces his earlier choice, "running calls open, finished ones folded": every fold threw the chat up and down. A running call is named in its step's line (spinner, name, target, elapsed time), so starting and ending change words, never the height. Its output and Abort are in the opened step.
- **A line once drawn stays.** A call that got its own line keeps it. A step rolls into the counter only when it is already above the view and the reader follows the bottom, so rolling is never seen. The turn's status line is as tall as the footer that replaces it.
- **What the reader opened stays open**, and what they closed stays closed: `open-memory.ts` keeps the call ids per task, in memory and in `localStorage` (ids only, no text). An opened step never rolls; the ones around it do.
- **Every call stays mounted in its place**, only hidden, so an open dock tab keeps following it and focus is never lost.
- **A long turn is stored as it goes.** The live part joins the stored run before it, so one run never shows as two.

Measured in Chromium on one live run of 20 calls, reader at the bottom: `main` jumped 10 times, 677 px in all; this makes 0 jumps, also at the turn's end and with the reader scrolled up. WebKit gives 0 too.

## Risks

- When calls run in parallel and an earlier one fails above a later one that already has a line, the failure's line goes in above it. Order was kept over stillness there.
- Aborting a long command takes one more click: open its step first.
- The words are the model's. A line can be plain ("I'm checking the results"), and more than half of Claude's begin with "I".
- Chat search does not look into thoughts, although their first sentences are now on screen. A hit would also have to unroll its step, so it was left out.
- A run cut by the page's edge counts only its loaded steps; the number grows as older messages load.

## Alternatives considered

- **One summary block** ("Read 11 files, searched 6 times"): shortest, but still only a counter.
- **One thin line per call:** shows everything; a long run is again a wall.
- **A strip of segments by time:** no words, and unreadable past about 60 parts.
- **A live tail that becomes the summary block:** changes its height when the turn ends, and never says why.
