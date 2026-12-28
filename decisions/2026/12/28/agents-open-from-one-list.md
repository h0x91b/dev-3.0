# Every agent opens from one list in Settings → Agents

## Context

Settings → Agents held 15 settings in one scroll: the default choices, one library of presets for all terminal
agents, everything of dev3 Agent, and options only Claude Code has. The user asked for dev3 Agent's settings on a page
of their own, with the choice between it and the terminal agents still in one place.

## Decision

- The page starts with one list: dev3 Agent, then up to three terminal agents, the rest folded
  into one row (the default choices must stay on a 13-inch screen). Then the
  default choices, then three settings that really apply to both kinds: rate-limit tracking, the project Claude folder
  and the default environment.
- A row opens the agent's inner page. It is `agent` on the `settings` route, so it is a step in the app's history:
  Back, the mouse buttons and Android Back work without code of their own. Esc and the page's own button go one level up.
- The category is also read from the route now. It used to be local state, and Back from an inner page would have
  returned to the first category.
- `settingsLocation` finds the page from the setting a link names, not from the page the link names. Old links with
  `extensions` + `harness-mcp-servers`, or `agents` + a row that moved, still land on the row.
- Settings only Claude Code has show on any agent that runs `claude`; links to them open stock Claude, which cannot be
  deleted.
- MCP servers moved here from Extensions, because only dev3 Agent uses them. Extensions keeps a link.
- The two kinds are called **dev3 Agent** and **Terminal agents**, words the app already used. The first picker column
  says **Agent** instead of "Harness".
- No stored key, default or file changed.

## Rejected

- Two new menu items. It is the shortest way in, but the menu grows to 14 and the user preferred it unchanged.
- Accounts and API models as tabs of the two kinds. Accounts serves both (Amazon Bedrock is one account), and
  API models serves terminal agents only.
