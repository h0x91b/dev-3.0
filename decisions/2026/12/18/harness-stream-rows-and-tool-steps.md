# Harness stream rows and tool steps

## Context

Direction C of the harness conversation turns the transcript from chat bubbles into a stream a long session can be scanned in, like a log. Each row needed to say when it happened and who spoke, and a turn of many tool calls should take one line until something in it needs a look.

## Decision

- **Rows, no bubbles.** Every message is a `StreamRow` (`src/mainview/harness/StreamRow.tsx`): a gutter with the minute and a glyph (you, the agent, another agent), then the content. The user's words and another agent's message are full-width rows with a start-edge identity border, not right-aligned bubbles. The minute shows only when it changes (`gutterTimes`), and the agent's glyph shows only where it starts speaking again (`gutterSpeakers`). Both are called in render order, so `TaskConversation` builds the rows before its JSX.
- **The gutter takes strings.** `AgentMessage` is memoized with `sameOwnTools`, so it gets the raw `at` and the glyph name. A formatted time object would be new on every render and would re-render every finished message on each streamed delta.
- **Narrow panes.** The transcript column is the container (`[container-type:inline-size]`). Below 40rem the gutter keeps only the glyph.
- **Tool steps.** In `AgentMessage`, consecutive tool calls form a step. The agent's words, a thought, an `ask_user` question or a `subagent` call end it. A step of two or more calls is a `ToolGroup` with a summary line ("3 tool calls · 1 failed · 1 running"). It stays open while its turn runs, while any call is not done, or while a call is open inline. Otherwise it folds, and the reader's own toggle wins.
- **Folded rows stay mounted.** A folded group hides its body with `hidden` instead of unmounting it. `ToolCard` publishes an open dock tab's data from an effect, and an unmounted row would freeze that tab.
- **One-line excerpts.** A folded running row shows its newest non-blank output line, and a failed row its first. The eight-line running tail is gone; the full output is one click away (inline or in a dock tab).

## Risks

- The step rule is positional. A model that interleaves empty text blocks between calls still groups, because empty text is skipped, but one that writes a word between every call gets no groups.
- The live turn's last call moves into a group when a second call arrives, which remounts its row. Inline-open state survives (the view holds it), and a row's own state is minimal.

## Alternatives considered

- **Group by time window.** Rejected: steps are what the agent did between its own words, which reads better than clock buckets.
- **Unmount folded rows.** Rejected: it breaks the open tab's live updates.
- **Text glyphs ("YOU", "AG") as in the mockup.** Rejected: they need translation and truncate in narrow gutters. The icons say the same, and an sr-only heading names each message for screen readers.
