# File explorer beside a dev3 Agent conversation

## Context

`decisions/2026/10/02/file-explorer-panel.md` placed the explorer beside a terminal only, and the task header hid its toggle on dev3 Agent tasks because they have no terminal. A dev3 task still has a worktree, so users lost the tree when they moved to the new agent.

## Decision

`TaskWorkspacePane` wraps the standalone dev3 conversation in the same `TerminalCompanion` it gives the terminal, enabled under the same conditions (worktree present, not narrow, not immersive), without `onOpenYazi`. On a terminal task one companion wraps the terminal panel and every chat tab, so the tree stays put across tabs and after the terminal ends (yazi only while the Terminal tab is on screen: it opens in the terminal, which a chat tab hides); the terminal keeps its single `children` slot, so it never remounts. The header's `file-explorer` runtime item no longer excludes dev3 tasks. Insert path keeps its one channel (`terminal-paste-request.ts`): `HarnessComposer` subscribes on its owner task id as a `"message"` target (a chat tab mounts only while selected, and then the background terminal does not listen) and inserts the text at the caret; `pasteTargetKind` lets the file menu's Insert item read "Insert path in message" there instead of "in terminal"; the subscription is counted per target and kind, so with no listener (a conversation still loading or failed, a chat tab whose terminal is in the background) the Insert row is hidden instead of dropping the click. `FileMenuScope`, the extension-facing API, is unchanged.

## Risks

The inserted path keeps shell quoting (`quoteForShell`), which reads fine to an agent but is not prose. A task whose box cannot take text (hibernated, newer version) answers Insert with a toast instead of the path: "wake the task" only when hibernated, a neutral one otherwise.

## Alternatives considered

A separate chat-only explorer component (two copies of one surface). A new "insert into composer" event (a second channel for the same request).
