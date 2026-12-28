# MCP servers load in one click, for one chat or for all

## Context
To use a server that was already set up in Claude Code, the user pressed Import in the chat's Context tab, landed in Settings, opened a list, ticked the server again, imported it, switched it on and confirmed a dialog: seven clicks with the way back, and the server then ran in every chat. He asked for the way skills work: load and unload in the chat's own list, with no import.

## Investigation
- The import copied a definition the user had already written and trusted in another app. The dialog after it asked about that same definition.
- Consent was global. A chat could switch a server off, never on.
- Other apps' files also hold servers of single projects (`projects` in `~/.claude.json`). Those come with a repository.

## Decision
- **One list.** `McpStore.overview` merges dev3's own list with the user-level settings of Claude Code, Claude Desktop, Cursor, Codex and pi. Servers that run the same thing are one row that names every app. The files are only read, and only when a list opens.
- **The click is the consent, when the definition is the user's own.** `trusted` means: the server is, right now, what the user's app settings say. Load (one chat) or the switch (every chat) then copies and approves it. The click carries the hash of what was on screen, and the host checks it against a fresh read.
- **Everything else keeps the dialog.** A server typed in here, edited here, or gone from its app needs `reviewed`, which only the dialog sends; the host refuses without it. No repository file is a source, so nothing from a repository can be `trusted`.
- **A chat's load holds the approval id** (`serversOn` in `context-choices.json`). Turning the server off in Settings, editing or replacing it ends the load. Only the host writes it: a `changeHarnessContext` call can take a server out, never put one in.
- **The copy is what runs.** When the app's settings change later, the row says so and offers them with a click. An unloaded server just takes the new ones.
- **A check beside the chat.** The click also connects once in the account worker and lists the tools, so the row says On, Not running or why it failed, with Retry. No message waits for it; the turn connects by itself as before.
- Foreign code, compaction, subagents and remote sessions are guarded as before, on the host and again in the worker.

## Risks
- An agent that can write to `~/.claude.json` can add a row to the list. It still starts only on the user's click, with the command or address on screen.
- Turning a server off in Settings also ends it in chats that loaded it on their own.
- The check starts a stdio server once more than the turn needs.

## Alternatives considered
- **Import everything silently at start**: writes other apps' secrets into dev3's file without a click. Rejected.
- **Read the other app's file at every turn**: a changed definition would run unseen. Rejected.
- **One click for every server**: a typed command would run without ever being shown whole. Rejected.
