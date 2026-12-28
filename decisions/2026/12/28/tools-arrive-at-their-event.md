# Nine dev3 tools are declared when their event happens

## Context

Every dev3 Agent request carried all of dev3's own tools, about 5,000 tokens. Nine of them make no sense before something happens: a question to withdraw, a discussion to answer, another task to deal with, a context list to edit, a loaded skill to unload.

## Decision

- **`tools-on-time.ts` leaves them out until their event**: the first `ask_user`, a discussion message, a message from or a command about another task, the first `context_list`, the first `skill_load`. Once declared, a tool stays for the whole chat. Which ones a chat has is read from its own history, so a restart or a compaction changes nothing.
- **Only on a model whose API takes additions** (pi's `supportsMidConvoToolChanges` or `supportsAdditionalTools`, with mid-conversation system messages). There the new tool is a message at the end. On any other model a changed tool list sends the whole chat again, so it gets every tool from the start, as before.
- **Their rules moved into their descriptions.** As system-prompt rules they would change that section each time a tool arrives.
- **A message to a running turn brings its tool before pi takes the message.** Waiting for pi's own `message_end` was one request too late: the agent read a discussion and had no tool to answer it.
- **A coordinator has the tools for other tasks from the start.**
- `image_gen` stays from the start: nothing tells dev3 that the user wants a picture.

## Proof

`in-memory/tools-on-time.test.ts` compares two requests in the real Claude and GPT formats: the system text, the tool list and every earlier message are the same bytes.

## Alternatives considered

- **pi's `tool_search`:** the agent would have to know what to look for.
- **One tool with many actions:** smaller, but one schema for unrelated arguments is easier to get wrong.
