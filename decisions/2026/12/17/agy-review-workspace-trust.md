# Check Antigravity workspace trust at launch

Superseded on 2026-12-22 by `decisions/2026/12/22/agy-review-trust-any-cli-version.md`: the grant no longer depends on the CLI version, and the launch no longer swaps in a resolved executable.

## Context

Every Antigravity reviewer used to ask about the same worktree. A task's base can name the reviewed branch itself, and that checkout can supply project defaults.

## Investigation

Checked Antigravity CLI **1.6.0** with `agy --version`, `agy --help` and its bundled `agy changelog`. Release 1.1.1 describes loading workspace hooks after trust, 1.5.32 fixes interactive prompts running before trust, and 1.6.0 describes startup discovery of plugin hooks. The [CLI settings](https://antigravity.google/docs/settings/?app=cli) describe `trustedWorkspaces`. The [discovery guide](https://antigravity.google/docs/customization-discovery/?tab=cli) lists `.agents`, `.agent`, `_agents`, `_agent`, `AGENTS.md` and `GEMINI.md`, including manifests for skills, rules, custom agents, plugins, hooks and MCP servers.

## Decision

In `src/bun/agy-workspace-trust.ts`, probe the selected executable outside the worktree on each foreign launch. Only the exact version above can receive a session grant, using the same executable path for launch. An unknown version, failed check or pending setup leaves the CLI's own trust decision in place. Recheck discovery and startup behavior before adding another version.

Trust lets the interactive CLI proceed with workspace customizations. [Hooks](https://antigravity.google/docs/hooks/?tab=cli) can run shell commands at session start, independently of tool approval. Treat plugins, workflows and MCP commands as executable even where the CLI does not document individual gates. This grant neither persists a decision nor changes dev3's foreign-code restrictions or the CLI's tool permission mode.

Compare executable paths to local `origin/HEAD` and root instructions to the merge base. The extra checks on `.gemini`, `.antigravity`, `.mcp.json`, `.codex`, `.claude` and dev3 config are conservative, not claims about CLI discovery. Tracked agy customizations and MCP files can call modified scripts, so even unchanged ones prevent a grant. Allow only exact generated agy files and the two other CLIs' local hook files among untracked configuration.

## Risks

The remote default may differ from the PR target or be stale. Nested prose and ignored files outside root configuration paths are outside the launch check. A wrapper can change the underlying CLI, and files can change after the probe. Omitting the grant cannot revoke prior user trust or correct older CLI behavior.

## Alternatives considered

Trusting a task once would cover later revisions. Same-repository branches can also introduce hooks.
