# Resolve and remove: a discussion's text leaves the context and the disk at the next compaction

## Context

Resolve folds a margin discussion to a marker and keeps it for good. A small side question is worth nothing later, yet its quote, question and answer stay in the agent's context, go into every compaction summary and stay in the chat's files. The user wants a second action after which the thread is gone and cannot come back.

## Investigation

- A thread's text is stored in four places: pi's session file (the notice as a user message, the `reply_in_discussion` call and its result), the ledger (`runs.jsonl`), the message log (`messages.jsonl`) and, until a turn takes it, an `inbox/` file. The agent's context tools make more copies: a folded topic that kept the message, the previews of `context_list`, and what `context_read` read back.
- Taking the thread out of the context at the click would change the start of every later request, and the provider's prompt cache would be lost.
- pi's `context_edit` with a null replacement hides an entry from the model but leaves its text in the file, where `context_read`, paging and any reader of the file find it.
- Readers keep byte offsets into the session file (`history-index.ts`), and other processes append to these files. A rewrite through a new file would break both.
- `session_before_compact` hands every handler the same event object, and pi summarizes from that object. What an earlier handler takes out of it reaches neither a summary model nor pi's own.

## Decision

- **The click appends one record** (`discussion-removed`). Every view, the queue and `reply_in_discussion` read threads through `discussionThreads`, which leaves it out, and transcript pages lose its words before they reach a window. The context does not change, so the cache stays.
- **At the next compaction** `discussion-cleanup.ts` takes the thread out of what is summarized, before any model is asked. Once pi has stored the compaction, the text is erased and pi reads its context again. A failed or stopped compaction erases nothing. A thread removed while a summary is being written waits for the next compaction, since this one may hold it. When only removed threads were left to summarize, no model is asked.
- **The agent's own cleanup may take it earlier.** `context_list` names it as `discussion/<id>`, and `context_edit` accepts only a drop of it.
- **Erasing writes over the line in place, at the same length** (`discussion-erase.ts`): a shorter JSON line and spaces. Entry ids, parents and every other byte stay. A reply becomes a `usage` entry, so what it cost stays counted.
- **Text is matched, never guessed**: by the length and hash recorded when dev3 sent it, or as dev3 words it now. A message the user typed that only looks like a notice stays.
- **Work stays.** A turn that did more than look things up keeps its replies and tool calls. A neutral line stands where the question was, and the thinking, which may quote it, goes.
- **The records go last** (`discussions-left-out` before, `discussions-erased` after). After a crash the next turn finishes the job from them (`eraseLeftOver`). Erasing twice gives the same bytes. The same step erases what the model does not have any more: a thread compacted before the click, one never sent, or one of a conversation the user started over.
- **The button is off while the agent works on the thread**: a message of it is on its way, its turn runs, or that turn stopped at an approval. The host checks it again. Otherwise an answer or a request in progress would vanish unseen.
- **One anchored confirmation, focused on Cancel**, says what cannot be undone, that the agent still knows the thread until the compaction, and that a decision made only there is forgotten.

## Risks

- These copies stay, by design or because dev3 cannot tell them apart: a summary written before the click, the agent's retelling in its normal replies, notes, commits and tasks, a subagent's own session, the provider's logs, and file system snapshots and backups.
- A chat that never compacts keeps the text on disk, hidden, until it does. So does one that never gets another turn.
- An older dev3 that opens the chat between the click and the compaction does not know the record: it shows the thread, and its compaction summarizes it.
- A turn that stopped at a planned restart, or continues after a crash, is checked against its file, so nothing is erased as it opens. The next ordinary turn does it.

## Alternatives considered

- **Hide with `context_edit` only:** the text stays on disk and `context_read` can return it.
- **Erase at the click:** loses the prompt cache of a running chat, which the user excluded.
- **Rewrite the session into a new file:** breaks byte offsets and concurrent appends, and leaves a second copy after a crash.
- **An undo toast instead of a question:** the text would have to be kept to give it back, and the promise is that it is gone.
