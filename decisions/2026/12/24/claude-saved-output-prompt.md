# dev3 refuses `sed`/`cp` on Claude's own saved output, so the agent retries instead of waiting

## Context

Claude Code saves a long command output to `<config dir>/projects/<cwd>/<session>/tool-results/<id>.txt` and tells the agent to read it. On managed dev3 accounts in auto mode, agents then stopped on "Claude requested permissions to edit ... which is a sensitive file ... resolves through a symlink to ~/.claude/projects/... outside the allowed working directories" and waited for a person (three cases on 24 Dec 2026).

## Investigation

Black-box runs of Claude Code 2.1.352, 2.1.357 and 2.1.358 on an isolated HOME with a fake local Messages API. Two things have to meet:

1. **Claude takes the read for an edit.** Its shell check proves only `sed -n N,Mp FILE` read-only. `$` and `/regex/` addresses, `5q`, `s///`, `-e` and `cp FILE` count as writes to FILE. The Read tool, `tail`, `head`, `grep`, `cat`, `awk`, and `sed` fed through stdin never ask.
2. **The edited path is under `~/.claude`.** A managed account's `projects` is a link to `~/.claude/projects` (`decisions/2026/07/29/claude-config-dir-share-by-default.md`). In auto mode the main account sends such an edit to the server classifier, but one that also leaves through a link always asks a person. Default and accept-edits modes ask on every account.

Nothing in settings lifts it. These still asked: `additionalDirectories` / `--add-dir` with the linked and the resolved folder, down to the session's own `tool-results`; `Read(...)` and `Edit(...)` allow rules for both spellings; `Bash(sed *)`; a `PreToolUse` hook answering "allow". A `PermissionRequest` hook is the only thing that decides it.

`PermissionRequest` names neither the reason nor, when the path sits in a shell variable, the folder (`permission_suggestions` is empty), so the command text has to be read. After a refusal Claude fires no `PostToolUse` and no `PostToolUseFailure`.

## Decision

`dev3 hook claude-permission` refuses a `Bash` request that runs `sed` or `cp` and names a `tool-results` file of the session's own project, and says what works (`misreadsClaudeSavedOutput`, `src/shared/claude-saved-output.ts`). The refusal needs no running app and moves no card. The project is matched by its folder name under `projects/`, not by the account path: a conversation resumed on another account still spells the old account's path. `dev3 hook claude-pre-tool` sends such a call without its id, because an in-flight entry nobody ends would keep the next real prompt open in the prompt ledger until the turn stops. The Claude protocol names the safe forms, which saves the refused call.

## Risks

- A command that mixes such a read with something that needs approval is refused whole. The message says to run that part alone, and it then asks as usual.
- The dialog can show for about a tenth of a second while the hook starts.
- If Claude Code learns to recognise these reads, no `PermissionRequest` fires and the refusal goes quiet by itself.

## Alternatives considered

- **Answer "allow".** dev3 would have to prove an arbitrary shell line read-only, and an allow also skips auto mode's check for the rest of that line.
- **Rewrite the command in `PreToolUse`.** It competes with the user's own rewriting hooks and changes what the agent asked for.
- **Give each account its own `projects`.** It breaks resuming on another account and would move existing data.
