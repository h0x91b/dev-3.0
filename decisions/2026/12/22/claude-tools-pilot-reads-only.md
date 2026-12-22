# The Claude tools pilot offers reading only, and only while Bash could do the same

## Context
The Claude Code mods audit proposed three dev3 commands as native tools (`$.tool.register`): read the task, add a note, message a peer. The hope was fewer quoting mistakes than in Bash. The risk: a mod's own calls show no permission prompt, so a tool can quietly do what a Bash rule forbids.

## Investigation
- Claude checks the tool under its own name (`mcp__dev3-inbox__…`), so rules written for `Bash(dev3 …)` do not cover it.
- `$.tool.check` answers for a Bash command, deny rules included, but **runs no PreToolUse hook** and asks no classifier. Hooks from plugins, skills and other mods are not visible in the settings either. So a mod can find a reason to refuse, but never proof that Bash would have been allowed.
- A process a mod starts runs outside Claude's sandbox unless it passes `sandbox: true`.
- 25 pairs of the same action (tool, and perfectly quoted Bash) sent the app identical requests through the real CLI. Wrapping the same texts in plain double quotes changed 3 of them and lost 1. How often a model quotes like that was not measured.

## Decision
- `claudeToolsFor` (`src/shared/claude-mod-tools.ts`) gives a launch no tools by default, `read_task` with the pilot on, nothing in a foreign-code task. The two writing tools are built and tested but never returned, because the proof above does not exist.
- Every call is refused, pointing to Bash, unless: Bash is offered in the session, no PreToolUse hook but dev3's own covers Bash, and `$.tool.check` says `allow` (not `ask`) for the full command in both spellings of the CLI. Only the main conversation may call.
- The CLI runs by argument list with free text on stdin, inside the sandbox when the session has one. The app's own rules (a coordinator's reminder choice, sender proof, limits) apply unchanged.
- A write with an unknown outcome is never repeated: the same call is refused for the rest of the session.
- Switched on by `"experimentalClaudeTools": true` in dev3's `settings.json`; there is no switch in the app until the pilot is measured. It takes effect in sessions started afterwards, and only where `claudeModFlag` loads the mod. While off, the mod is the same file as without the pilot.
- Served at `tool.run`, after Claude's permission check. No `tool.check`, consent or permission hook is registered.

## Risks
- On a machine with any PreToolUse hook on Bash (RTK, for example) the pilot stays silent.
- A PreToolUse hook that comes from a plugin, a skill or another mod is not seen. For reading one's own task card that was accepted.
- In a mode that asks, Claude may ask about `read_task` although `dev3 current` in Bash is pre-approved. dev3 adds no rule for it.
- Claude refuses the whole module if one part breaks its rules (`$` passed to a nested function, `on` passed to any, an event hooked twice), so a mistake here would also stop messages. Plain stubs do not show it; `claude-mod-engine.test.ts` does, where Claude is installed. At launch `claude plugin validate` then leaves the whole mod out.

## Alternatives considered
- **`$.tool.call({ tool: "Bash" })` from the mod.** It would run PreToolUse hooks and the sandbox, but turns every ask into an allow, ignores deny rules and puts text back into a shell command.
- **Serving at `tool.call`.** Runs before the permission check.
- **Pre-approving the tools in settings.** Changes the user's permissions for an unproven gain.
- **Tools behind ToolSearch (`isDeferred: true`).** Saves about 100 tokens and costs a search call before the first use.
