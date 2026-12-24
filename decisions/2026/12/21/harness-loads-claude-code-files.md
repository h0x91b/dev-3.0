# The harness reads Claude Code's instruction files and skills

## Context

A dev3 Agent got the project's `AGENTS.md`, `~/.agents/AGENTS.md` and `~/.agents/skills`, but none of what a terminal Claude agent reads: `~/.claude/CLAUDE.md`, `~/.claude/rules/`, `~/.claude/skills/`, and the checkout's `CLAUDE.local.md`, `.claude/CLAUDE.md`, `.claude/rules/` and `.claude/skills/`. pi loads one context file per directory (`AGENTS.md` before `CLAUDE.md`) and `harnessLoaderSources` sets `noSkills`, so a user moving between a Claude task and a dev3 Agent task lost their rules and skills.

## Decision

`src/bun/harness/claude-files.ts`, wired in `startHarnessTurn` (`turn.ts`), so every turn (subagents too) gets them:
- `~/.claude/CLAUDE.md` and `~/.claude/rules/**/*.md` join the `<user_global_instructions>` block after `~/.agents/AGENTS.md`, one element per file, read through `readInstructionFile` and deduped by real path. They stay on a foreign-code turn, as the global `AGENTS.md` does, except what belongs to that checkout: a relative `CLAUDE_CONFIG_DIR` resolves into it, and the branch's files are not the user's. A Claude folder inside a foreign checkout is not read at all, neither files nor skills, so the branch's links out of it lead nowhere, and a file outside whose real path is inside it is dropped. When `CLAUDE_CONFIG_DIR` is pinned (the project's env, the global default, or dev3's own env from a shell-profile export), that folder replaces `~/.claude` for these files and the skills below, with nothing of `~/.claude` mixed in, as a terminal Claude task of that project reads it. The host resolves it once with the launch precedence, project env over the inherited one (`harnessClaudeDir`), and both the `/skill:` list and the turn (`HarnessTurnRequest.claudeDir`, copied to subagents) use that folder, so they cannot disagree.
- The checkout's `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md` and `.claude/rules/**/*.md` are appended to pi's context files and pass `harnessContextFiles`: none on foreign code, none whose real path leaves the checkout, each file once. A `CLAUDE.md` beside an `AGENTS.md` now loads, which reverses the "pi's first file only" point of `harness-user-global-agents-md`.
- A rule with `paths:` frontmatter is included with its globs (`applies_to=` in the user block, a leading line in the project's) and the model applies it only to matching files. Claude Code loads such rules lazily; the harness has no file-access hook to do that.
- Skills: the worktree's `.claude/skills` already comes from dev3's skill catalog (`harness-project-skills`). This adds only the Claude folder's `skills` (`HarnessSkillPolicy.claudeDir`) to the catalog's global group, after `~/.agents/skills`, so a name both have is the `~/.agents` one and a project skill still replaces either. The turn (`turnSkills`) and the composer's list (`listHarnessSkills`) pass the same folder, and `skillScope` names it, so a pinned folder is another list. The catalog's scan follows pi's rules, so nested folders and root `.md` files there load too, where Claude Code reads one level deep: one scan rule for every skill folder was preferred over a Claude-only one.

## Risks

- More prompt text per turn: a large rules tree costs context on every turn. The walk stops at 5 levels and 200 files.
- `@path` imports inside `CLAUDE.md` are not expanded; the model sees the line and can read the file itself.
- `~/.claude/skills` holds dev3's terminal copies of its skills; `~/.agents/skills` wins the name, and `dev3`/`dev3-tmux` are filtered as before.

## Alternatives considered

- Asking users to copy rules into `~/.agents/AGENTS.md` and link skills into `~/.agents/skills`: a workaround, and dev3 rewrites part of that file.
- A one-level scan for the Claude folder only, as Claude Code reads it: a second scan rule beside the catalog's, which already reads the worktree's `.claude/skills` with pi's rules.
- Lazy path-scoped rules through a pi extension watching tool calls: closer to Claude Code, but a second loader to keep in step for a small gain.
