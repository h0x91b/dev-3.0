# MCP tools load on demand: `tool_search`, `tool_load`, `tool_unload`

## Context
Every approved MCP tool was declared in every request of a dev3 Agent chat. Ten servers with 20 tools each add about 170 KB (37.8k tokens by dev3's counter) to each request, and the model picks from 200 schemas it mostly never uses. `harness-mcp-servers.md` had chosen direct tools only.

## Investigation
- pi 1.7 can register a tool as `deferred`: not declared until `setActiveTools` names it. pi stores the change in the session as `toolsAdded` / `toolsRemoved`, applies it at the next request and replays it on resume, edit and compaction. Models with native tool changes keep the cached prefix; the others get a new tool list, one cache miss per change.
- pi's own `tool_search` takes one query and loads what it finds, so several needs cost several calls and several cache misses, and nothing unloads.
- On a restore pi declares what it last declared, whatever consent the server runs under now, and never brings back a tool the session once dropped. dev3 therefore keeps its own loaded set.
- pi waits for servers before a search without a limit. Its before-prompt server list depends on what has connected, which would change the system text between turns.
- pi names a tool `mcp__<server>__<tool>`: server `a` with tool `b__c` and server `a__b` with tool `c` share an ID, and who gets it depends on who connects first.
- A script (codemode) may call every deferred tool, loaded or not, and a nested call is never held for approval.

## Decision
`ToolDiscovery` (`src/bun/harness/tool-discovery.ts`), one per turn, over pi's MCP extension with every tool `deferred`.
- **Search** ranks with pi's BM25 over all servers: up to 8 queries, 20 results each, 8,000 characters in all, one line per tool, no schemas. It names each server it could not read and why. IDs are pi's tool names.
- **Load and unload** take up to 20 IDs, give each its own outcome and run one at a time in the order written. A change takes effect at the next request; earlier calls and results stay.
- **The loaded set** is replayed from the stored results of the chat's own branch. Each load holds its server's `approvalId`: off and on, edited or replaced means not restored. A server that is only down keeps its loads for when it is back. The model is told, in a hidden message, which tools went and which came back.
- **Servers still connect at the start of a turn, in the background.** The first request does not wait unless the chat has loaded tools; a search or a load waits up to 15 s, and a later search retries a failed server.
- **The prompt** lists the servers' names and the user's descriptions (up to 4 KB) and says when to search.
- **Names that read as another server's tool are left out** and reported by the search, so an ID never changes hands.
- **Scripts** call only loaded MCP tools, and none while the user approves calls, even in an approved script: its text does not show the arguments a call will have.
- Search, load and unload never ask: they reach no server's tools and widen no consent. The loaded tool's own call parks as before.

Measured with `mcp-payload` in the contract driver, first request, 10 servers × 20 tools: 190.6 KB before, 23.1 KB after, 20.4 KB with no server. The servers' share fell from 170.2 KB (37.8k tokens) to 2.7 KB (0.7k tokens).

## Risks
- A task that needs an MCP tool takes two more model calls before the first use.
- The model may not think to search. The server names, the tool descriptions and a guideline say when to; no real model was measured.
- A call to an unloaded tool gets pi's plain "not found", which does not say how to load it.
- `Bm25Ranker` and `createToolSearchDocument` are deep imports, and `watchMcp` relies on how pi's MCP extension registers its handlers. The contract scenario `mcp-discovery` covers both end to end.
- Keyword ranking misses synonyms; the no-match line and several queries per call are the remedy.

## Alternatives considered
- **Connect a server only when it is searched, from a cached catalog**: fewer processes, but the first search would miss new servers and show old definitions. Rejected: a correct first search matters more.
- **pi's `tool_search` as it is**: one query, automatic load, no unload. Rejected.
- **One proxy tool that calls any MCP tool**: hides the tool from the approval card. Rejected, as before.
- **Reaching MCP tools through scripts only**: the user would approve code instead of calls. Rejected.
