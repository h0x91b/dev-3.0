# A chat survives a broken message in its history, and a turn always ends

## Context

An MCP server or an extension's tool that answers `{ "content": [{ "type": "text" }] }`, a text block with no text, ended a
dev3 Agent chat for good. pi stores the block, then reads `block.text.length` when it counts the context
(`pi-ai/dist/utils/estimate.js`), before the first request of that turn and of every later one. Switching the extension or the
server off did not help. The same came from a `tool_result` or `message_end` handler, a `before_agent_start` message and
`pi.sendMessage`. A reply whose tool call was damaged made the agent loop: about 550 model requests in 8 seconds.

Separately, a throw inside `finish()` in `turn.ts` left a turn without a result: the chat stayed busy and Stop answered "not running".

## Decision

- **`src/bun/harness/sound-history.ts` is the one gate.** It wraps the session manager's `_appendEntry`, so whatever writes to
  the history, a part pi cannot read becomes a short note. A `tool_result` and a `message_end` handler after every extension do
  the same to the live message, which pi reads before it is stored.
- **A message an extension broke is put back as it was**, not patched: a reply without its calls leaves results nobody asked for.
- **An already damaged chat is repaired in memory when it opens.** The file is not rewritten for it: the note is only a
  reading of the entry, and a later version may read it better.
- **Details that cannot be stored are dropped** (a cycle, a BigInt, a function). A disk error is still passed on.
- **`finish()` always gives a result**, and the host ends a turn itself when it is still open `stopOverdueMs` (10 s) after its
  Stop ran out of grace. That worker is recycled, as after a turn whose abort hung.

Checked on 271,458 stored entries of 361 real chats: none was changed, 72 ms in all.

## Risks

- A block type a later pi adds is replaced by the note until `soundBlock` knows it. Check it when pi is updated.
- `_appendEntry` is not public in pi. A build without it fails when a chat opens, with a clear message, not silently.
- An extension that damages the worker's globals still breaks the turns of its own worker. That needs a process of its own.

## Alternatives considered

- **Patch pi's estimate alone:** other readers of the same block (compaction, the provider adapters) would still fail.
- **Rewrite damaged files:** touches the user's data for a reason the reader can handle.
- **Validate only extension results:** MCP servers, handlers and stored chats reach the same history.
