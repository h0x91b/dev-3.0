# The dev3 harness agent folds blocks and finished topics in its own context

Superseded in part on 2026-12-28 by `decisions/2026/12/28/old-talk-becomes-a-summary-by-age.md`: `keep` holds recent and unfinished messages, not every instruction that still applies, and may name a message an earlier fold took.

Superseded in part on 2026-12-23 by `decisions/2026/12/23/harness-images-beside-session.md`: a fold no longer stores a message's images again.

## Context

The user pasted large logs into a dev3 conversation. Under H10a (`harness-model-managed-context`), the agent could not
free that space: user messages were never offered for editing. The user asked for a block inside a user message to
become a marked agent summary in the model's context, with the request and constraints around it kept verbatim and the
original readable again. The visible history and the stored originals must stay untouched.

## Investigation

pi 1.7.0's `appendContextEdit` already accepts a user message as a target, with string or block-array content, so
image blocks survive a rewrite (`session-manager.js`). pi keeps only the newest edit per target, and a new entry cannot
be inserted mid-history. A2 pastes reach the model as fences the host built itself, one backtick longer than the
paste's longest run, so a fence scan finds them by exact offsets.

## Decision

- **H10a's rule changes for user messages, and only this far:**
  - a user message is still never dropped or replaced as a whole;
  - only a delimited block inside it can be folded: a closed ``` / ~~~ fence (A2's `Pasted text` header folds with
    it), or an image;
  - the host splices the marker plus the agent's summary into the message, so every other character stays the user's.
  - Tag delimiters (`<log>…</log>`) and undelimited text are out; a later slice could add them.
- **Code:** `context-fold.ts`, wired into `context-edit.ts`.
  - **Finding blocks:** `userBlocks` finds them, and `context_list` offers those of at least 500 tokens.
  - **The fold itself:** `context_edit` takes `fold` with a summary of at most 2,000 characters.
  - **Rebuilding the message:** `foldedContent` rebuilds the message from the original with every recorded fold, so a
    second fold keeps the first.
  - **Reading it back:** `context_read` returns the original by line ranges (40k characters per call) after checking
    its sha256 against the record. An image comes back as an image.
- **Record:** each fold writes a `dev3-context-fold` custom entry in the same boundary batch as its `context_edit`.
  - So the record is atomic with the edit and belongs to the edit's branch: an H8 edit of the message takes the fold
    with it. `runs.jsonl` is not branch-aware, so it is not used.
  - The transcript reads the record into `folds` on the user message. `pastedFolds` names the A2 chip a fold covers by
    the run-start piece offsets, never by parsing.
- **UI:** one `ContextMarker` (`src/mainview/harness/ContextMarker.tsx`) now draws every context marker: dropped,
  summarized and folded. A folded chip carries the same glyph.
- **Cache:**
  - A fold rewrites the request from its message on, once, like any edit.
  - Folding a block in the latest message re-sends only the current turn.
  - Folding an older message re-sends everything after it.

### Topic folds (request 2)

- **What a topic is:** whole finished turns only. `context_fold` takes `from` and `to`, the ids of two turn-starting
  user messages in context, and folds everything from `from` to the end of `to`'s turn. A turn after `to` must
  exist, so the current turn is never folded. A range holding a compaction, a branch summary, an open tool call or a
  queued edit is refused, so a fold never splits a step.
- **The carrier:** pi cannot insert an entry mid-history, so the topic's first user message carries it.
  - Its content becomes a user-role marker that names itself as the agent's, then Done / Decided / Still open (each at
    most 2,000 characters), then the user messages named in `keep`, copied by the host word for word with their images.
  - Every other entry of the range gets a null `context_edit`.
  - A reply is still never rewritten (H10a); the carrier is the user's message, and it says it is not their words.
  - Anthropic merges the carrier with the next user turn, the same as pi's consecutive user messages today.
- **Reading it back:** `context_read id="<from>/topic"` lists the topic's messages, and any of their ids reads one back
  by lines.
- **Record and history:** a `kind: "topic"` record joins the same boundary batch. The transcript marks every message of
  the topic with `topic` and the carrier with `topicFold`. The view groups them under one marker with a quiet rule,
  and a reply inside a topic shows no "dropped" line of its own.
- **Folding again:** a range may hold an earlier folded topic, from the same message or a later one. The new record
  lists every message that earlier topic covered (`ContextView.covered`), so it alone describes the topic; the newest
  record from a message is the topic, in `context_read` and in the history (review 2728 W1, W2, N1).

## Risks

- A fold of a message with images stores those images again inside the `context_edit` entry (pi needs the whole
  content), so the session file grows by them once per fold of that message. Folding four screenshots one per turn
  stores them about six times over, so the tool's guideline asks for every block of a message in one call.
- Whether a model really resumes after a topic fold without redoing the closed work is a behaviour check. The fake
  provider proves only the context it gets: summary present, closed output absent, kept words verbatim, neighbours
  byte-identical (`context-fold-topic` contract scenario).
- A refold written by the first build of topic folds (before review 2728) lists only the messages still visible then.
  `context_read` opens the earlier topic inside it on read, but the history's marker counts only what that record
  lists.
- The real providers have not been tried with a rewritten user message. pi's projection sends the same shape a plain
  prompt has, and the fake endpoint accepts anything.
- An unclosed fence is never a block. When typed text leaves a fence open, the A2 paste after it is found by its
  `Pasted text (N lines):` header at the start of a piece: the fence line right under that header starts the paste's
  block instead of closing the typed one. A typed fence the paste's fence cannot close (tildes, or one longer) still
  hides the paste, so that paste cannot be folded; the user's words are never folded outside a fence they closed.
- Older builds (N-2) ignore the `dev3-context-fold` entries, as pi does every plain custom entry, and never render a
  user message's edit, so the message shows whole there. A model running on an older build still sees the marker,
  which names `context_read`, a tool that build does not have.
- The composer refused messages over 100,000 characters (`MAX_MESSAGE_CHARS`), so a 150 KB log reached a conversation
  only through a file or a tool. `decisions/2026/12/20/harness-message-limit-1mb.md` raised it to about 1 MB.

## Alternatives considered

- **Replace the whole user message with an agent summary.** Rejected: the user's request and constraints would pass
  through the agent's words.
- **Upload the block into the worktree and send a path.** Rejected for the same reasons as A1/A2: branch pollution,
  and the model would read it only through a tool.
- **A topic of any message range, cut mid-turn.** Rejected: a cut through a tool call leaves the provider an
  unanswered call, and a mid-turn summary has no clean "done".
- **A new summary entry before the range.** Not possible: pi appends entries, and its projection only replaces
  existing ones.
- **Store fold records in `runs.jsonl`.** Rejected: they would outlive an edit that branches the message away.
