# The user's own changes to one chat's context

> **Partly superseded by `decisions/2026/12/28/one-click-mcp-servers.md`:** a chat may load a server that is off everywhere else, and the lists show what a found server runs or connects to, masked.

> **Partly superseded on 2026-12-29 by `decisions/2026/12/29/per-chat-tool-switches.md`:** a single MCP tool has a switch instead of Load / Unload, and off now hides it from search and refuses a call.

## Context
The Context tab showed what a dev3 Agent turn loads, but only the agent could change it. A user who saw a skill they did not want, or 40k tokens of a text the agent was done with, could only ask for it in words. The user decided that a text they unload leaves with the next message, not with the next cleanup.

## Investigation
- pi's session file only grows. A `context_edit` entry changes what the next request carries and keeps the original, so history, export and the visible conversation stay whole.
- A skill's text can sit in a `skill_load` or `read` result, in another tool's output (`cat`), in dev3's own restore message and in a `/skill:` message of the user. A user's message may hold the block and the user's own words.
- pi builds its context when the session opens. Entries dev3 appends after that reach the request only after `_refreshFinalizedContext()`, which is private.
- Retry, a planned restart, crash recovery and an approved batch continue a message that already went out. Applying newer clicks there would change a running turn.

## Decision
- **Two sets per chat** in `context-choices.json` beside its ledger: `chosen` (what the tab shows) and `applied` (what the newest message went out with). The difference is the "next message" card. Undo copies `applied` back. No other chat and no global file is written.
- **A new message sends `chosen`**; a run that continues an old one sends `applied`.
- **Each click has an id.** The worker (`SkillLifecycle.applyChoices`, `ToolDiscovery.applyChoices`) writes it to the branch once, so a retry, a restart or a crash never applies it twice, and what the agent did later stands. An edited message leaves the branch, and its clicks apply again.
- **Unloading a skill** (`skill-removal.ts`) replaces every copy the next request would carry. A user's message loses only the block dev3 put there. The unload also unpins, since a pinned text would come straight back. The agent may load it again if the task needs it; hiding the skill is what forbids that.
- **Hidden** takes the skill off the agent's list and refuses `skill_load`. The user can still type `/skill:`.
- **MCP servers** can only be switched off below the shared approval, never on above it. The host leaves the server out of the turn, so its tools are neither found nor callable.
- **MCP tools** follow the on-demand model (`harness-tool-discovery.md`): the click is replayed by `replayLoads` beside the agent's own loads, bound to the same consent. Unloading saves tokens; it is not a block, and the tab says so by its words (Load, Unload), not a switch.
- **"Use shared settings"** clears hidden skills and switched-off servers. Loaded texts and tools are not settings, so they stay.
- **The cost is shown before it is paid**: at most the text after the removed one for a skill, the whole context for a change of the skill or tool list, which stand first.
- **Discovery** of servers in other apps runs when the MCP section or the tab opens, on the desktop only. It returns name, app, transport and whether dev3 can run it. Commands, URLs, variables and secrets never leave the store; adding one still goes through the import and the consent.

## Risks
- `_refreshFinalizedContext` can go away on a pi upgrade. The turn then fails with a clear error instead of sending text the user took out; the contract scenario `context-choices` covers it.
- What the agent wrote itself (a quote, a summary) and a part of the file printed by a shell command are not recognised and stay. A partial `read` is.
- The token figure is an upper bound: how much a provider reads again depends on its cache.

## Alternatives considered
- **Mark as unloaded and wait for the next cleanup**, as the agent's own `skill_unload` does: cheaper for the cache. Rejected by the user: a click must do what it says.
- **Apply at once, inside the running turn**: changes a request the model is working from. Rejected.
- **Ask the agent in a hidden message**: not reliable, and costs a call. Rejected.
- **Hide single MCP tools from search**: a second meaning of "off" beside the agent's load and unload. Rejected; the server switch covers it.
