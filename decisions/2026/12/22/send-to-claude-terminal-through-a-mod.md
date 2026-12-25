# Messages reach a Claude Code terminal through a mod, never through keys

Superseded on 2026-12-24 by `decisions/2026/12/24/type-the-users-click.md`: the user's click is typed wherever dev3 can type. The mod carries it only on Windows.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/type-offers-into-unconnected-terminals.md`: the mod stays the first route, but where it is absent or provably never took the text, the user's click types it. "Never through keys" and the copy button for other sessions no longer hold.

## Context

The inline task button (`inline-task-message-button`) could not send to a task whose agent runs in a terminal: typed keys may answer a permission dialog, land in a menu or mix with a draft. It offered "Copy and open" instead, which users found confusing and which one user saw copy nothing.

## Investigation

Claude Code documents in-process plugins ("mods", https://code.claude.com/docs/en/plugins/mods/api). `$.prompt.submit({ text, asUser: true })` queues a prompt until the session is idle and starts a turn that the model reads as the user's own words; hooks and the transcript still show the plugin as its origin. It is not typing, so it reaches neither the prompt box nor an open dialog. `claude plugin validate` and `claude plugin test` run a mod on Claude's own engine without a session or a model; the shipped mod passes there on 2.1.352 and 2.1.355. **No real session has been tried yet**: how it looks in the terminal, a draft in the prompt box, an open permission dialog and Auto mode are unverified.

Rejected: typed keys, channels, Claude's cross-session messages, hook context, and Remote Control. They either can hit the wrong prompt or arrive as something other than the user's message.

## Decision

- `src/shared/claude-mod.ts` generates one mod. `claudeModFlag` (`src/bun/agent-hooks.ts`) adds `--plugin-dir` to a Claude launch only when every check passes: program `claude`, version at least `CLAUDE_MOD_MIN_VERSION`, a hook CLI that knows the socket methods, no policy file that sets `disableSideloadFlags` to anything but `false`, `claude --plugin-dir <mod> plugin list --json` listing it, and `claude plugin validate <mod>` accepting its code (`claude-mod-preflight.ts`). The list also names a module the engine refuses as enabled, so validation decides about the code, once per Claude binary and mod hash. `AgentHookLaunch.modRefused` says why a launch goes without it: `policy`, `unsupported`, `cli`, `broken` or `unknown`. Under that policy the flag would stop Claude from starting, so any doubt means no flag.
- `src/bun/claude-inbox.ts` is the transport. The app writes a bell file with no content; the mod, which looks once a second, runs `dev3 hook claude-inbox` to take the text over the CLI socket, and reports `queued`, `started` or `dropped`. Text stays in the app's memory. A receipt on disk lets any dev3 record a late outcome.
- Origin is explicit. `user` comes only from the click in the app (`sendMessageOffer`); there is no socket or CLI method that puts a message in. `peer` is for other agents and is submitted without `asUser`. dev3 never passes `consent`, so a sent message is not the user's approval of a tool.
- Bound to session id, task and pane, and checked again when the session takes the text. Not taken in 10 s means not sent. Taken without a report means unknown, and it is never sent again. `queued` is never shown as read.

## Risks

- Programs of the same user can write dev3's files or imitate a session; they could already type into the terminal.
- Only sessions started or resumed after the update can receive. Others keep the copy button.
- After Esc, Claude drops queued prompts and refuses new ones until the user types. The card says it was not sent.
- Whether `plugin list` itself is refused under `disableSideloadFlags` was not tested: it needs a system policy file. The policy files are read first for that reason.
- The engine follows `$` only into functions declared at the top of the module, and refuses the whole module otherwise. Plain stubs do not catch this; `claude-mod-engine.test.ts` does, where Claude is installed.

## Alternatives considered

A permanent child process per session (about 50 MB each), putting the text in the bell file (message text on disk), and one mod per feature (several flags and policies to check).
