# Harness stream rows and tool steps

The tool steps are superseded on 2026-12-26 by `decisions/2026/12/26/agent-runs-as-a-story.md`: a thought no longer ends a step, the summary line and its fold are gone, and so is "open while running, folded once done" (also of the 2026-12-20 change): every call now starts folded. The rows, the gutter, "folded rows stay mounted" and the one-line excerpts stay.

## Context

Direction C of the harness conversation turns the transcript from chat bubbles into a stream a long session can be scanned in, like a log. Each row needed to say when it happened and who spoke, and a turn of many tool calls should take one line until something in it needs a look.

## Decision

- **Rows, no bubbles.** Every message is a `StreamRow` (`src/mainview/harness/StreamRow.tsx`): a gutter with the minute and a glyph (you, the agent, another agent), then the content. The user's words and another agent's message are full-width rows with a start-edge identity border, not right-aligned bubbles. The minute shows only when it changes (`gutterTimes`), the first time of a new day carries the date (and the first time of all, unless it is today), and the agent's glyph shows only where it starts speaking again (`gutterSpeakers`). Both are called in render order, so `TaskConversation` builds the rows before its JSX. The gutter follows the content in the DOM and the grid puts it first, so a screen reader meets a message's heading before its time.
- **The gutter takes strings.** `AgentMessage` is memoized with `sameOwnTools`, so it gets the raw `at` and the glyph name. A formatted time object would be new on every render and would re-render every finished message on each streamed delta.
- **Narrow panes.** The transcript column is the container (`[container-type:inline-size]`). Below 40rem the gutter keeps only the glyph.
- **Tool steps.** In `AgentMessage`, consecutive tool calls form a step. The agent's words, a thought, an `ask_user` question or a `subagent` call end it. Every step renders through one `ToolStep` keyed by its first call, and from two calls up it adds a summary line ("3 tool calls · 1 failed · 1 running"). A lone call goes through the same element with no toggle, so when a second call joins, the first row keeps its parent and its keyboard focus (review 2692 W1). A group stays open while its turn runs, while any call is not done, while a call is open inline or is the dock tab in front. Otherwise it folds, and the reader's own toggle wins.
- **Folded rows stay mounted.** A folded group hides its body with `hidden` instead of unmounting it. `ToolCard` publishes an open dock tab's data from an effect, and an unmounted row would freeze that tab.
- **One-line excerpts.** A folded running row shows its newest non-blank output line, and a failed row its first. The eight-line running tail is gone; the full output is one click away (inline or in a dock tab).

## Risks

- The step rule is positional. A model that interleaves empty text blocks between calls still groups, because empty text is skipped, but one that writes a word between every call gets no groups.
- Rendering a lone call bare, outside `ToolStep`, would bring back the remount and drop focus to the page; the W1 test in `HarnessConversationView.test.tsx` guards it.

## Alternatives considered

- **Group by time window.** Rejected: steps are what the agent did between its own words, which reads better than clock buckets.
- **Unmount folded rows.** Rejected: it breaks the open tab's live updates.
- **Text glyphs ("YOU", "AG") as in the mockup.** Rejected: they need translation and truncate in narrow gutters. The icons say the same, and an sr-only heading names each message for screen readers.
