# Tools of extensions and MCP servers are switched off per chat

## Context
The Context tab could switch a chat's skills and MCP servers, not its tools. An extension's tool stood in one flat list with dev3's own, and nothing said where it came from. The user asked to tell them apart and to switch the added ones off.

## Investigation
- pi answers a call to a tool it does not hold with "Tool X not found", before any `tool_call` hook runs.
- pi never declares a tool again once a session dropped it. An extension turned off and on in Settings stayed without its tools in every open chat.
- An extension's tool may replace one of dev3's by name (`read`).
- Extensions load in subagents. MCP servers never do.

## Decision
- **Grouped by origin.** Extensions and MCP servers are cards of their own, each with its tools under it. dev3's own tools are "Built-in tools" in the view-only part, with no switch: a chat without bash, read or ask_user breaks.
- **One switch per tool.** It replaces the Load / Unload of a single MCP tool. On means the agent may find and load it by itself; off means it is gone. A whole server keeps Load / Unload, since that starts and stops a program.
- **Off is off** (`src/bun/harness/tool-switches.ts`). An extension's tool never reaches pi's registry, so a tool it replaced stands again. An MCP tool registers as `hidden`: not found, not loadable, not callable. A call gets a reason in place of pi's "not found", and is never put to the user for approval.
- **The rest of the extension runs on**: its prompt text and hooks. The row says so once a tool is off. Settings → Extensions stops all of it.
- **Stored as `toolsOff` and `extensionsOff`** in `context-choices.json`, with the rules of the other choices: from the next message, undo, and the cache cost shown before it is paid. Starting the chat over keeps them. A subagent gets its parent's, like hidden skills.
- **Tools come back.** Each change of the extension tools pi holds is written to the session (`dev3.extension-tools`). A tool that was absent last turn is declared again; one its extension put aside stays aside. A resumed run writes nothing.
- **"new"** marks a tool that came into a running chat, for a day. A server's tools count only if the server already listed some.

## Risks
- An older dev3 ignores the two new fields and drops them when it writes the file: those tools are on again there.
- The refusal rewrites pi's result in its `tool_execution_end` event, before pi stores it. A pi upgrade can break that; the in-memory test covers it.
- A switch is not a sandbox: an extension's other code can still do what its tool did.

## Alternatives considered
- **A block in `tool_call` only**: the tool stays declared and costs tokens. Rejected.
- **One Tools card for every origin**: an extension and its tools would stand in two places. Rejected by the user.
- **Keep Load / Unload beside the switch**: two meanings of off in one row. Rejected.
