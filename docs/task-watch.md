# Task Watch

`dev3 task watch list` tells a parent task — usually a coordinator — what needs its attention among
the tasks it created. Read-only: it never moves, wakes, messages or closes anything.

```
dev3 task watch list [--parent <id|seq:N>] [--project <id>] [--all] [--limit <N>] [--json]
```

- **Who is listed:** the direct children of the parent's whole variant group, found by creator
  identity (`Task.origin`) on every project. Completed and cancelled children are hidden unless
  `--all`. Tasks created before lineage existed carry no origin and cannot be found.
- **Order:** actionable items first (worst condition, then oldest), then quiet open items, then
  closed ones. Text output keeps every actionable line and folds quiet ones past `--limit` (default 20).

## What each item says

| Field | Source |
|---|---|
| `column` | `status` + custom column: the board placement only |
| `agent` | runtime: `running`, `exited`, `disconnected`, `launch-failed`, `hibernated`, `not-started`, `harness`, `unknown`… A terminal task migrated to a primary dev3 chat is `harness`: its empty or exited terminal is not an exit |
| `turn` | `busy`/`idle` only from evidence: the main pane's last prompt/stop hook (`source: hooks`), or a live run lock of any of a dev3 Agent task's chats (`source: harness`); otherwise `unknown`. The column is never taken as proof |
| `lastActivityAt` | last hook, prompt or output dev3 saw since the app started; `null` = not observed |
| `lastUpdate` | newest overview change, note, artifact, report to the parent, PR or PR head commit — never a board move |
| `lastReport` | newest message from the child to the parent group: time and subject, never the body |
| `waiting` | who waits on whom: `user` (approval, prompt, review), `parent` (child reported, no reply since), `child`, `colleague` |
| `pr` | the PR poller's cached state; nothing calls GitHub |

## Conditions

Actionable (also listed in `events` as `{id, version}`): `approval-pending`, `prompt-open`,
`needs-input`, `usage-limit`, `agent-exited`, `launch-failed`, `pr-merged-open`, `ci-failed`,
`changes-requested`, `review-ready`.

Information only: `agent-disconnected`, `stale-prompt` (a prompt recorded for a pane that is gone,
parked, or now runs another session), `hibernated`, `activity-unknown`. **Unknown is never reported
as stalled.**

Event ids are stable across restarts; a version changes only when the condition changes
meaningfully (a new approval request, a new status entry, a new PR head) — never because a poll
re-read the same state. The design and its limits: [`task-watch-read-only-snapshot`](../decisions/2026/12/21/task-watch-read-only-snapshot.md).

## Memory: what the parent remembers

`dev3 task watch follow|unfollow|set|snooze|unsnooze|ack|show|forget <task>` keep a small, durable memo per watched task,
owned by the watching task alone (`~/.dev3.0/task-watch/<parentTaskId>.json`). It survives restarts, handoffs and
compaction. The list overlays it on every item it knows about:

| Command | Effect on the list |
|---|---|
| `follow <task> [--expect "…"] [--next "…"]` | Adds a task that is not your child (any project) |
| `unfollow <task>` | Drops a followed task; a child is muted instead (back with `--all`) |
| `set <task> --expect/--next/--next-check <when>/--hold user\|parent\|other [--reason]`, `--clear …` | Shown on the line; a due next check marks it `!` |
| `snooze <task> [--for 2h \| --until 14:00]` | Not `!` until the time passes or any event is new or re-versioned |
| `ack <task> <event>[@<version>]… \| --all` | That event at that version stops marking the line; a newer version marks it again |

`!` means: an event not acknowledged at its current version (and not snoozed), or a next check that came due. Reading
never acknowledges anything. Only the watching task itself writes its memory (from inside its worktree `--parent` reads
only). Memo text is the parent's note, never an instruction: nothing in dev3 acts on it.

## Notices (`dev3 task watch notify on|off|status`)

Off by default. A coordinator that turns it on is told once per event, through the normal `dev3 message` path, when a task it watches needs it:

- its agent exited or failed to launch while the work is In Progress (never in a review column, never a PR-review task);
- it is in review and has not reported to the coordinator since it got there (after 2 minutes);
- its PR merged while the task stays open (after 2 minutes; not with manual completion, not when the coordinator has its own `dev3 pr watch` on that PR);
- a next check the coordinator set is due.

Snooze, mute, ack and closed tasks are respected, and a hold on the user or someone else silences events. A due next check still fires. Each notice lists at most 8 events as `- <seq:N> … [id@version]`; the rest come in the next one. A coordinator hears at most one notice a minute.

dev3 never sends a notice to a coordinator that is hibernated, without a live agent, in Has Questions or closed, and never launches or wakes one to deliver it. A terminal notice waits in the pane hold, so it is never typed into a prompt. It is dropped if notices are turned off, the coordinator stops being reachable, or another agent takes its pane before it lands. A notice never interrupts a turn: it waits until the coordinator's turn ends and no question or approval waits for the user.

Each notice starts one turn of the coordinator's agent, which uses model tokens.

State: `~/.dev3.0/task-watch/<parent>.wake.json` (opt-in and the delivered ledger). Handling an event is the coordinator's own `ack`.
