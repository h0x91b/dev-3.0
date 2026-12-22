# dev3 Agent reads skills from the task worktree, on the task's own trust signal

## Context

A dev3 Agent loaded only `~/.agents/skills` and dev3's own harness skills, and the composer listed those once per app. A repository's `.agents/skills` or `.claude/skills` reached neither the model nor `/skill:`. The composer and the worker also scanned with different code: one level deep and a line parser on the host, pi's recursive scan and a YAML parser in the worker.

## Investigation

- `Task.foreignCode` is the only trust signal the host keeps. It is decided at creation from the start ref (`isForeignBranchRef`), and it already gates checkout `AGENTS.md`, setup scripts, `.mcp.json`, MCP and extensions. `projectTrusted` is never sent by the host, and turning it on would also load the project's `.pi/` settings and extensions.
- pi drops the loser of a name collision (`loadSkills`), so a losing global skill cannot be recovered from its result.
- pi expands `/skill:<name>` by an exact match on `getSkills()`, and leaves `disableModelInvocation` entries out of the prompt.
- A SKILL.md whose frontmatter is not valid YAML, often an unquoted `: ` in the description, is dropped by pi and cannot be expanded either.

## Decision

`src/bun/harness/skill-catalog.ts` is the one catalog. `turnSkills` is the worker loader's `skillsOverride`; `listHarnessSkills` (RPC) builds the composer's rows from the same function. Nothing is cached, so a trust change or an edited file counts on the next call. A read that failed in passing gives the composer no list at all, never a shorter one.

- **Where:** dev3's own dir, then the worktree's `.agents/skills` and `.claude/skills`, then `~/.agents/skills` and the task's Claude folder's `skills` (`harness-loads-claude-code-files`); each group sorted by name, so an unchanged set gives a byte-identical prompt. The project checkout is never read.
- **Trust:** project skills load only when `foreignCode` is false. The renderer sends a task id; the host reads the folder and the trust from the stored task, and the worker checks again. A project file must really be inside the worktree (`realpath`), whatever links lead there. On foreign code a link from `~/.agents/skills` into the worktree is refused too.
- **A run that started trusted** keeps its catalog, so once the task becomes foreign `handSteer` hands it no more messages: they wait for the next turn, which has none of the project's skills.
- **Names:** a project's skill replaces a global one of the same name: one entry in the prompt and in the suggestions. The global one is reached only when its source is named, as `global:<name>`. The explicit forms are hidden loader entries (`explicit`, `aliasOf`), which pi expands and never lists to the model. A file cannot claim such a prefix in its own name.
- **Loaded and pinned skills** (`skill-lifecycle.ts`): `project:x` is the same skill as `x`, so it is never loaded twice. A pin holds a name and a version: when `x` comes to mean another file, after the project's copy or the trust is gone, its body is not restored. A pin on `global:x` survives the project dropping its own `x`.
- **dev3's names:** a project never supplies a skill named like one dev3 installs (`DEV3_SKILL_NAMES`).
- **One parser:** `yaml` and `ignore` are direct dependencies at the versions pi ships. The `project-skills` contract scenario compares the scan with pi's `loadSkillsFromDir`.

## Risks

- An ordinary task whose agent checks out someone's pull request by itself stays trusted, as it already does for `AGENTS.md`.
- A skill body sent before the task became foreign stays in that conversation's history.
- Every existing chat misses its prompt cache once, because the skill section gets a fixed order and the project's skills.
- A skill dropped for invalid YAML shows only in the log.

## Alternatives considered

- Passing the project's folders to pi as `additionalSkillPaths`: the global skill of a shared name is lost, links out of the worktree are followed, and the host still needs its own scan.
- `projectTrusted: true` for ordinary tasks: also runs the project's `.pi/` extensions.
- Asking the worker for the composer's list: one scan, but opening a chat would start an account worker.
- Listing both sides of a collision, the global one as `global:<name>`: two entries for one name, and the user asked for the project's to replace the other.
