# Send coordinator board changes only

## Context

Every message delivered to a coordinator ended on a full `<dev3-board>`. On a 100-row board that is ~12k characters, and in a dev3 conversation each queued message carried its own copy, so two reports 26 seconds apart put two identical boards into the model's history when only one status had changed. The live chat also clipped a text part at 8,000 characters, which cut the board's closing tag off and showed raw XML.

## Decision

`coordinatorBoardTrailer` (`src/bun/coordinator-board.ts`) keeps, per recipient, the row signatures of the last board it built (`src/bun/coordinator-board-baselines.ts`, in memory). With no baseline, or one older than `BOARD_FULL_REFRESH_MS` (1 h), the board goes whole. Otherwise only changed rows go, as `<dev3-board since="…">` (`renderCoordinatorBoardDelta`), and nothing at all when nothing changed. A row's signature (`boardRowSignature`) holds absolute times, never the printed relative age. The diff runs over the uncapped rows, so a row cut by the 100-row cap never reads as removed; a finished task aging out of the 24-hour window is not reported; a live task gone back to To Do shows with its new column, a deleted one as `deleted`. A delta listing more than half the board is sent whole instead.

A recipient is a terminal task or addressed pane, or a dev3 conversation key. The baseline is forgotten whenever the earlier board may be missing from the agent's context: a refused delivery or a trailer that was built but not typed (`AgentPromptEpilogue.lost`), Claude's `SessionStart` (startup, clear, compact) through `agent.sessionStarted`, and in a conversation a compaction, a context edit, an edit of the newest message, a new conversation, or a queued message dropped over the window. The model is also told how to recover: a `since` board it no longer holds means paging `dev3 tasks list --open`.

The live push keeps whole boards out of its 8,000-character clip (`clipBoardsWhole`, `src/shared/clip-boards-whole.ts`); only the text around them is clipped. A board is bounded by its own row cap.

How to read a board is said on the whole one only (2026-12-28), as that is what every recipient gets first and again after a compaction dev3 sees; the coordinator prompt alone would not do, since a user can replace it. A `since` board carries one line that stands alone: changed rows only, all others unchanged, and where to get the board if the earlier one is gone. How to address a variant is said only on a board that shows one.

## Risks

A context lost in a way dev3 cannot see (Codex or another harness compacting with no hook) sees deltas against a board it no longer has until the hourly full refresh; the instruction tells it to page the board meanwhile. Each queued conversation message still carries its own delta, so a burst there costs a few small deltas, not one. A native-terminal held message folds its trailer in at queue time, so its baseline advances before the text lands.

## Alternatives considered

Building the board once at the conversation's drain time would coalesce bursts perfectly, but it means rewriting the inbox's recorded prompts and their part split; the per-message delta gets most of the saving with no change there. Persisting baselines on disk was rejected: an app restart is exactly the moment to send the whole board again. Collapsing the board in the UI alone would have left every token in the model's history.
