# File explorer beside a dev3 Agent conversation

## Context

`decisions/2026/10/02/file-explorer-panel.md` placed the explorer beside a terminal only, and the task header hid its toggle on dev3 Agent tasks because they have no terminal. A dev3 task still has a worktree, so users lost the tree when they moved to the new agent.

## Decision

`TaskWorkspacePane` wraps the standalone dev3 conversation in the same `TerminalCompanion` it gives the terminal, enabled under the same conditions (worktree present, not narrow, not immersive), without `onOpenYazi`. The header's `file-explorer` runtime item no longer excludes dev3 tasks. Insert path keeps its one channel (`terminal-paste-request.ts`): `HarnessComposer` subscribes on its conversation key as a `"message"` target and inserts the text at the caret; `pasteTargetKind` lets the file menu's Insert item read "Insert path in message" there instead of "in terminal". `FileMenuScope`, the extension-facing API, is unchanged.

## Risks

The inserted path keeps shell quoting (`quoteForShell`), which reads fine to an agent but is not prose. Agent chat tabs inside a terminal task still show no explorer: their key is `<task>~<chat>`, and wrapping them would need a second frame beside the hidden terminal's.

## Alternatives considered

A separate chat-only explorer component (two copies of one surface). A new "insert into composer" event (a second channel for the same request).
