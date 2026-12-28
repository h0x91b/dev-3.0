# MCP servers in dev3 Agent chats: a consented list, never ambient config

> **Note, 2026-12-28:** the list moved from Settings → Extensions to dev3 Agent's page in Settings → Agents (`decisions/2026/12/28/agents-open-from-one-list.md`). The rest holds.

> **Partly superseded by `decisions/2026/12/22/harness-tool-discovery.md`:** tools are no longer declared directly, they load on demand, and the first request no longer waits for servers. Consent, launch and redaction rules here still hold.
>
> `decisions/2026/12/22/harness-context-choices.md` adds a switch per chat below the approval, and looks for servers in other apps when the section opens (names only) instead of on a click.

> **Partly superseded by `decisions/2026/12/28/one-click-mcp-servers.md`:** there is no import, a server found in the user's other apps needs one click and no dialog, and a server may be on in a single chat. The definition hash, approval ids, launch and redaction rules still hold.

## Context
Users asked for MCP tools in dev3's own harness. pi 1.7 ships an MCP extension, but its defaults are wrong for dev3: a stdio server inherits the worker's whole environment (account keys included), values expand `!cmd` and `${VAR}`, it reads and writes `mcp.json`, `mcp-auth.json` and `mcp.log` in the account folder, and failures stay silent in a headless turn. `harness-trusted-tier-extensions.md` and review 2591 already ruled out reading project or account MCP files.

## Investigation
- `StdioTransport` takes `inheritEnv: false` and an explicit `env`; `createMcpExtension` takes `loadConfig`, `createTransport`, `credentials`, `logPath` and `openUrl`, so dev3 can hand it resolved launches and keep every file and browser step out.
- An approved call parked before the turn's MCP tools registered ran into "Tool mcp__x__y not found": the approval replay runs in `before_agent_start`, ahead of pi's startup wait. `runApproved` now waits for those tool names first.
- A parked call carries only a tool name, and a namespace is just the server's name: switching a server off and on, or removing it and adding another under the same name, would have let an old Run reach a server the user never approved that call for. The contract scenario's negative control (guard removed) shows exactly that: the replacement server receives the call.

## Decision
- One global list, `~/.dev3.0/harness-mcp-servers.json` (0600, `McpStore` in `src/bun/harness/mcp-store.ts`). A server is added off; turning it on stores the hash of the definition the consent dialog showed, and any edit after that makes it "changed" and leaves it out until reviewed. Imported servers (Claude Code, Claude Desktop, Cursor, Codex and pi user settings, read only) land off too.
- Every consent gets a fresh `approvalId` (disabling drops it). A call parked for approval records its server's id (`bindParkedMcp`), and Run replays it only while that same id is loaded (`staleMcpCall` in `src/bun/harness/mcp-turn.ts`); otherwise the call returns "Not run" to the model.
- Turns load approved servers only for the user's own code: never for foreign code, compaction or subagents (`forTurn`, and `turnMcp` in `src/bun/harness/turn.ts` checks again).
- A stdio server gets a fixed OS allowlist (`mcpBaseEnv`) plus its own variables; `${NAME}` resolves against dev3's environment at launch, `!cmd` is refused, the folder defaults to home, never the worktree. HTTP is https or loopback http, token headers only; OAuth sign-in is deferred, a 401 says how to add a header.
- pi gets in-memory credentials, `/dev/null` as its log and no-op browser and config writers. Secret-looking args, URL parts, env and header values are masked in every view and redacted from errors (`src/bun/harness/mcp-servers.ts`).
- A server that fails is recorded on the turn's `run-end.mcp` and shown as a note under that turn; the turn itself goes on. Settings → Extensions → MCP servers (only while dev3 Agent is on) adds, imports, approves and tests; like extensions (D12) those are desktop only, while a remote session may test, switch off or remove.

## Risks
- An approved server runs as the user, unsandboxed, in every own-code chat; the consent says so and Cancel holds focus.
- The masking is a heuristic: a short secret in a plain argument can show. The consent dialog still names every variable and the exact command.
- pi's MCP internals (`dist/extensions/mcp/oauth.js`, `dist/core/auth-storage.js`) are deep imports and can move on a pi upgrade; the contract test covers the path end to end.

## Alternatives considered
- pi's own `mcp.json` per account or project: ambient, unconsented, and follows foreign branches. Rejected (review 2591).
- Passing the worker environment minus `PI_*`: still leaks unrelated credentials. Rejected.
- Proxy mode (one `mcp` tool that searches servers): hides which tool runs from the approval UI. Direct tools only.
