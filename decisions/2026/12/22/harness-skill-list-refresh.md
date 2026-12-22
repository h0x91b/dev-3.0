# The dev3 composer's skill list: hourly while open, and /reload-skills

## Context

The composer read its skill list once per app launch, so a skill installed later stayed invisible until a restart. The model was never behind: every turn builds a new pi loader and reads the skill folders again.

## Investigation

A report that `/ide` offered only `video-*` while `ideation` sat in the worktree's `.agents/skills` was a different fault: `harnessLoaderSources` sets `noSkills` and passes `~/.agents/skills` and dev3's own folder only, so project skills reached neither the composer nor the model, with `projectTrusted` on or off. A refresh cannot fix that; loading them is separate work. The `composer-commands` contract scenario shows the turn side: an unchanged folder resends the previous request byte for byte as a prefix, and a real change replaces the system message alone.

## Decision

- `src/mainview/harness/skill-list.ts` keeps one list per owning task (its chat tabs share it). Only the mounted composer has a timer: it reads on open, at 60 minutes of age, and when the window, focus or connection comes back to an overdue list. The timer wakes at most every minute to compare the wall clock, since a sleeping laptop stops timers; it calls the host only when the list is due. Typing never reads.
- `/reload-skills` reads at once and replaces a read already on its way, which may predate the user's edit; an older answer is dropped. It holds no turn, sends nothing, leaves attachments in the tray and keeps words typed after it. Its answer is one line in the composer's bottom padding, where the shortcut hints sit (`composer-height-ignores-the-draft`), until the user types; the hourly read says nothing.
- The host answers `{ scope, skills, error? }`. `scope` names whose skills these are and under what trust; `skills: null` means a passing read failure (`EMFILE`, a folder that cannot be listed). The window keeps its last good list only within one scope, and tries again a minute later.
- An unchanged list keeps its array, and a changed one keeps the highlighted row by key, so a refresh under an open menu never moves what Enter picks.

## Risks

A dropped connection hides a trust change until the next answer, so an old name may be offered meanwhile; suggestions grant nothing, and what a turn loads is decided on the host. The composer lists one folder level, while pi also reads nested skills and loose `.md` files in the root, as before. A changed skill costs one prompt-cache miss, which happened before this change too.

## Alternatives considered

- Watching the folders on the host and pushing: instant, but a watcher per open task, unreliable across symlinks and network homes, for a list that changes a few times a week.
- Reading whenever the menu opens: a scan and an RPC as the user types.
- Throwing on a failed read: the window would not learn that the scope changed, and would keep another scope's skills.
