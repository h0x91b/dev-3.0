# Check Antigravity workspace trust at launch

## Context

Every Antigravity reviewer used to ask about the same worktree. A workspace grant enables repository hooks independently of command approvals.

## Investigation

A task's base can be the reviewed branch itself. Its checkout can also supply project defaults, so neither value establishes a trusted baseline.

## Decision

For foreign agy commands, compare HEAD against the local symbolic origin/HEAD and check the current files in `src/bun/agy-workspace-trust.ts`. Compare root instructions from the merge base to ignore upstream-only edits. Nested prose is outside the launch check, while nested agent configuration is covered. Check ignored files too, allowing dev3's exact agy hooks and skill and the other CLIs' local hook files. Keep the grant in session settings only. Leave trust to agy if setup is pending and require a fresh launch after a missing binary.

## Risks

The remote default may differ from the PR target or be out of date. Tracked agy customization and MCP files require a prompt even when unchanged because they can invoke modified scripts. Ignored untracked files are inspected only at the workspace root and under its configuration directories. A change after command construction is outside this check.

## Alternatives considered

Trusting a task once would cover later revisions. Same-repository branches can also introduce hooks.
