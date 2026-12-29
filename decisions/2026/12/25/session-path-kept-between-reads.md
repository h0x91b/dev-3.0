# An opened session keeps its path and its projected context between reads

## Context

pi walks a chat from its last entry to the first on every `getBranch()` and twice in every `buildSessionProjection()`, and copies the whole session before each boundary to preview an extension's drafts. pi and dev3 together do that tens of times a turn. In a profile of the soak bench at 150 MB these walks were almost half of the worker's work; reading the file, which an audit had suspected, was a tenth.

## Decision

`src/bun/harness/session-path.ts` replaces the two methods on the one session a turn opened, so pi's calls and ours profit alike without a changed call site.

- **The path grows** by the entries between the new leaf and the kept one. A leaf that does not lead back to the kept one (a branch, an edit, a failed write) starts over.
- **The context grows** by entries that only add themselves: messages, custom entries, usage, labels, model and effort changes. A context edit, a compaction or anything unknown is built by pi's own function over the kept path. So the rules of compaction and edits stay pi's.
- **Callers get copies** of the lists: some reverse them, and pi appends to its messages.
- **A boundary without drafts is previewed on the session itself.** With drafts pi still makes its copy, and since 2026-12-28 the copy keeps its path as well: pi checks every edit against the whole branch and builds the copy again after each handler, so a cleanup of 300 edits over 60,000 entries took 2.7 s (now about 0.25 s).
- Whoever replaces a stored entry under its own id calls `forgetSessionPath`. Only `eraseInMemory` does.

Worker CPU for six turns at 150 MB fell from 18.3 to 7.4 s, the median turn from 2.9 to 1.1 s, and the time to the first model request from 1.8 to 0.5 s (load 60-70).

## Risks

It relies on pi's private `leafId`, `byId`, `fileEntries`, `_createBoundaryPreviewManager` and `_applyBoundaryDrafts`; opening throws when they are missing, so a pi update shows it at once. `session-path.test.ts` compares it with pi after random mixes of appends, edits, compactions and branches; read `buildSessionProjection` again on a pi update.

## Alternatives considered

- **A loader that yields, or a parsed session kept warm between turns.** Reading 77 MB takes about 0.15 s, and a warm copy would hold 120-250 MB for each idle chat.
- **A memo in each of our callers.** pi's own calls are two thirds of the walks.
- **Joining tokens before they cross to the main thread.** With 20 chats at 66 tokens a second dev3's main thread used 6 % of a core for everything.
