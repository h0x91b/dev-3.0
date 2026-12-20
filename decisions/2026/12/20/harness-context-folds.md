# The dev3 harness agent folds blocks inside user messages in its own context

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

## Risks

- A fold of a message with images stores those images again inside the `context_edit` entry (pi needs the whole
  content), so the session file grows by them once per fold of that message. Folding four screenshots one per turn
  stores them about six times over, so the tool's guideline asks for every block of a message in one call.
- The real providers have not been tried with a rewritten user message. pi's projection sends the same shape a plain
  prompt has, and the fake endpoint accepts anything.
- An unclosed fence is never a block. When typed text leaves a fence open, the A2 paste after it is found by its
  `Pasted text (N lines):` header: the fence line right under that header starts the paste's block instead of closing
  the typed one. A typed fence the paste's fence cannot close (tildes, or one longer) still hides the paste, so that
  paste cannot be folded; the user's words are never folded either way.
- Older builds (N-2) ignore the `dev3-context-fold` entries, as pi does every plain custom entry, and never render a
  user message's edit, so the message shows whole there. A model running on an older build still sees the marker,
  which names `context_read`, a tool that build does not have.
- The composer refuses messages over 100,000 characters (`MAX_MESSAGE_CHARS`). A 150 KB log therefore reaches a
  conversation only through a file or a tool, not a paste. Folding makes raising that limit possible, but it is not
  raised here.

## Alternatives considered

- **Replace the whole user message with an agent summary.** Rejected: the user's request and constraints would pass
  through the agent's words.
- **Upload the block into the worktree and send a path.** Rejected for the same reasons as A1/A2: branch pollution,
  and the model would read it only through a tool.
- **Store fold records in `runs.jsonl`.** Rejected: they would outlive an edit that branches the message away.
