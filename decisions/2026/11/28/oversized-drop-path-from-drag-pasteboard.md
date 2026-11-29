# Oversized drops paste the original path, read from the macOS drag pasteboard

## Context

Dropped files are uploaded into the worktree (`worktree-uploaded-dnd-files`), capped at 100 MB per file. Past the cap the drop only showed an error, although on the desktop the file is already on the host disk. WKWebView gives the page no host path, and Electrobun has no native drop hook.

## Investigation

Finder writes the dragged file URLs to `NSPasteboardNameDrag` at drag start, and they stay there after the drop until the next drag. A probe read real Finder paths (unicode, spaces) back well after the drop. The pasteboard can be stale or hold promised files with no URL, so a bare read is not proof.

## Decision

`src/native/macos/dev3-drag-paths.m` returns the drag pasteboard's file paths into one fixed 1 MB buffer (0 when they do not fit). `src/bun/drag-file-paths.ts` (`matchDroppedFile`) accepts only the single candidate whose NFC basename, byte size and mtime (±1 s) match; no reported mtime, or a path with C0/C1 control characters, gives null. Remote RPC calls always get null. The renderer (`oversizedDropPath` in `src/mainview/utils/droppedFiles.ts`) asks only for a file over the cap, from the existing per-file upload `catch`, and inserts the path in POSIX single quotes (not the double quotes first asked for: inside those `$()`, backticks and interactive `!` would expand). Linux and Windows return null, since Electrobun exposes no drag data there, so they keep the plain error.

## Risks

A same-name, same-size, same-mtime file from an earlier drag could match if the current drag left no URLs; it still names a real identical file. The path is typed into the pty as keystrokes, so control characters (`^B ^H \r`) could break out of the quotes (reproduced against zsh in review); such paths are refused. The pasteboard is read off the AppKit main thread, which is unverified as safe, so the shim wraps it in `@try/@catch`. Without the shim (a dev build that skipped `build-native-macos.sh`) the loader returns null.

## Alternatives considered

Spotlight/`mdfind` was rejected as heuristic, as in the 2026-04-16 record. Swizzling `performDragOperation:` on Electrobun's WKWebView hooks a view the framework owns. An out-of-process `osascript` read avoids the dylib but departs from the house shim pattern and was not verified after a real Finder drag. Streaming uploads past 100 MB would still copy multi-GB files into the worktree.
