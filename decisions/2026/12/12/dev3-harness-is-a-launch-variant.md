# The dev3 harness is a launch-time choice, not a kind of task

> Partly superseded on 2026-12-24 by `decisions/2026/12/24/automations-on-dev3-agent.md`: automations offer dev3 Agent, and their "Default agent" is the user's real default. Items 9 and 10 no longer cover them.
>
> Item 10 partly superseded on 2026-12-24 by `decisions/2026/12/24/coordinators-start-on-their-setting.md`: the coordinator default offers dev3.

> Partly superseded on 2026-12-21 by `decisions/2026/12/21/chat-permissions.md`. The user can change mode during a turn. Foreign code no longer enforces Ask since 2026-12-23 (`decisions/2026/12/23/foreign-review-bypass-default.md`).
>
> Partly superseded on 2026-12-21 by `decisions/2026/12/21/chat-account-switch.md`: the account is no longer fixed for a variant's life; the composer switches it per conversation.

Partly superseded on 2026-12-21 by `decisions/2026/12/21/same-task-harness-chats.md`. The + Agent dialog also offers dev3 as an independent chat on tmux tasks. The terminal launch identity remains intact.

Status: **Accepted (the user's rulings, 2026-12-12).** Setting off = dev3 tasks hidden completely; the account is fixed
per variant, the model may change mid-task like `/model`; no last-pick memory (parity); legacy tasks are imported once.

Supersedes these parts of `decisions/2026/12/09/own-harness-design.md`: D5's storage (the parallel `harness-tasks.json`,
the `harness-worktrees/` root for new tasks, seq aliases; D5's "off means hidden" stays, re-keyed), `Task.agentHost`,
D4's composer-owned account/model pick (`composer.json`, `harness-composer.json`), H4b-0's Save & Start, and the New
Task "Runs in" control. D1–D3, D4's rendering, the ledger, lock, inbox and turn mechanics are unchanged.

## Context

The user tried the harness and ruled: "Our harness is just one entry in the list of harnesses. It changes the UI (no
terminal inside, our chat instead) but must NOT change the logic of dev3." Until now the choice was made at creation
("Runs in"); the task then lived in a separate file, could have no variants, skipped the Launch dialog and ran on an
account and model nobody picked.

## Decision

1. **A dev3 task is `Task.agentId === "builtin-dev3"`** (`DEV3_AGENT_ID`, `isDev3Variant` in
   `src/shared/dev3-agent.ts`). `Task.agentHost` and `Task.seqAliases` are deleted. `applyTaskUpdate` keeps a dev3
   task dev3: a patch naming another agent drops the agent, config, account and Bedrock fields.
2. **`builtin-dev3` is never written to `agents.json`** and is not in `DEFAULT_AGENTS`/`mergeWithDefaults`;
   `saveAgents` strips it (`agents-persistence.test.ts`). The renderer's agent list gets it from the host (slice S2).
3. **Dev3 tasks are ordinary records in `tasks.json`**, prepared under the ordinary `worktrees/` root and launched by
   the ordinary paths, one row per variant (S2 wires the Launch dialog; S3 moves account/model onto the task).
4. **Legacy `harness-tasks.json` records are imported once, non-destructively** (`importLegacyHarnessRecords`,
   `importLegacyHarnessTasks` in `src/bun/data.ts`, run at boot from `rehydrateTaskLifecycles` whatever the setting).
   Each record without `importedAt` is copied into `tasks.json` as a dev3 task, keeping its id, worktree path and D2
   folder; a taken seq gets the next free one, while variants of one group keep their shared seq. `tasks.json` is
   written first, then `importedAt` is stamped in the legacy file as a content rewrite that also wraps it as
   `{ importedInto, records }` (see Risks): never a move, rename or delete. A crash between the two only re-stamps. Pure reads show unimported records in memory without writing.
   Each imported task becomes a variant: `configId` = the retired global approvals toggle's mode plus its
   `composer.json` model, `accountId` = its `composer.json` account; a terminal agent's stale config is dropped.
   The account carries its label (`accountLabel`) only when the harness registry holds it: a pre-#2578 pi account id
   keeps no label, and the composer then says it is not a dev3 harness account rather than "removed" (we keep the id
   instead of dropping it, because a dropped id would be fixed on the registry default at the next turn: a silent
   provider switch). dev3 rows already on the board with an unparseable `configId` (imported before S3, or made by
   "Runs in") get the same mapping once, at boot or the next mutator read (`backfillDev3Choices`).
5. **Setting off = hidden completely.** D5's seams stay, keyed on `isDev3Variant`: `loadTasks`/`getTask` drop dev3
   records, every save merges the hidden ones back (byte-for-byte, `harness-tasks-data.test.ts`), the push and
   notification seams drop them, the CLI filters `tasks.json` while `settings.json` says off (exit 54 stays).
   Allocation reads unfiltered, so a hidden seq or variant index is never reused. Mixed groups show only their
   visible members; indexes may have a gap. Settings re-counts hidden tasks on every toggle.
6. **Boot puts a cut-short dev3 run right.** A dev3 task left `preparing`/`tearing-down` by a restart goes through
   `bootObserved` (with no tmux probe) before its ledger recovery, so it is never stuck in `preparing`.
7. **The choice lives on the task (S3).** `Task.accountId` + `Task.accountLabel` are the variant's account, fixed for
   its life at launch (S2) or, failing that, by its first turn, which stores the registry default it ran on
   (`HarnessConversations.fixAccount`, review 2582 B1); only an unfixed task follows the default. The composer shows
   it read-only, and a removed (named by its stored label), signed-out or foreign account disables it rather than
   falling back to another. `Task.configId` is `dev3ConfigId(mode, model)` (`src/shared/dev3-agent.ts`); the
   composer's model pick rewrites only the model (`HarnessConversations.setModel`), like `/model`, and the transcript
   marks the switch. Approvals follow the mode alone: the global "Ask before tool calls that change things" toggle and
   its writer are gone, a variant without a mode never asks, and `harness-approvals-setting.ts` keeps only the reader
   the import uses. Its stale sidecar and settings.json copy stay on disk for builds that still read them.

7. **The Launch dialog offers dev3 as a virtual agent (slice S2).** `DEV3_AGENT` (`src/shared/dev3-agent.ts`) has no
   command and two model-free presets, the Mode column's approval policies. Only `getRendererAgents()` serves it, second
   in the list and only while the setting is on, re-pushed by `harness-visibility-switch.ts` on every toggle; every host
   launch path keeps `getAllAgents()`. Its Model column is the variant's harness account's models (`dev3LaunchModels`),
   its account row `AgentAccountIndicator`'s `dev3` kind over `listHarnessAccounts()`. Hidden, not disabled, while off.
8. **One launch pipeline.** `startHarnessTask`, Save & Start's bypass and "Runs in" are gone: Save & Start, "+ Variant",
   scratch, add attempts, scheduled launch and start-after all go through `moveTask` → lifecycle. `preparationSucceeded`
   from To Do emits `queueLaunchPrompt`, which sends a dev3 task's description as its first turn
   (`src/bun/harness-launch-prompt.ts`; a failure ends that turn with an error instead of failing the start).
9. **A dev3 Settings default lives apart, in `defaultLaunchAgentId`/`defaultLaunchConfigId`**; `defaultAgentId` stays a
   terminal agent (`normalizeDefaultAgents` in `settings.ts` moves a dev3 value out). Only `launchDefault()` reads the
   pair: the Launch dialog's first row, the CLI launch-approval dialog and `adoptDefaultDev3Launch`, which adopts it at
   dispatch (`service.ts`, before `transition`) in the same write that leaves To Do, because item 1's guard refuses dev3
   once the task has started. Automations' "default", CLI agent spawn and the approval list keep the terminal default.
   While the setting is off the dev3 default counts as unset: the terminal default launches, and Settings says so.
   The launch also stamps `accountId` + `accountLabel` (the pick, else the default of that moment), so a later change
   of default never moves a running variant (`stampDev3LaunchAccount`). A dev3 row with no signed-in account blocks
   Launch; its account line says why and signs in on the spot (`useDev3LaunchBlocked`).
10. **Terminal-only pickers never list dev3**: Spawn agent, Bug Hunters, automations, column agents, the AI reviewer,
   the coordinator default, the model catalog and the Settings preset library (`withoutDev3Agent`);
   `assertTerminalAgent` refuses it in `spawnAgentInTask`/bug hunters, and `saveAgents` strips it again on the host.

## Risks

- **Older builds (v1.66.x and earlier) see dev3 tasks** as ordinary cards: opening one fails with "Agent not found:
  builtin-dev3" before any tmux session exists, so no agent runs. That holds only while `builtin-dev3` stays out of
  `agents.json`, which is pinned. Reopening a completed one there starts the default agent: an explicit user action.
  So does launching a To Do dev3 task there: the Launch dialog makes it a terminal task for good once an agent is picked.
- **An older build's boot marks an active dev3 task idle** (no tmux session to find). Nothing here writes it back, so
  `isTaskDisconnected` is false for every dev3 task: it has no terminal to lose.
- **Builds from before the import (main between the harness file and this change, e.g. v1.66.1 ebceeac0)** load
  `tasks.json` and `harness-tasks.json` together. After the import the legacy file is rewritten in place as
  `{ importedInto, records }`: those builds cannot iterate it, treat it as unreadable and leave it out of their saves,
  instead of showing every imported task twice and writing `seqAliases` into it. The importer reads both shapes.
- **A terminal task never becomes a dev3 task once it has a workspace** (worktree, or any status but To Do): its tmux
  session would be orphaned, so `applyTaskUpdate` refuses. A To Do task without one may launch on dev3 while the setting
  is on. The other direction is dropped silently, because legacy start paths stamp a terminal agent.
- **"Hidden" holds only in builds that know dev3**; the parallel file used to hide them from older builds too.
- **Hidden records lost on save**: the largest risk of one shared file; every mutator is covered by a while-off test.
- **An older build's boot sends a `preparing` + dead task to To Do**: a prepared dev3 variant leaves `preparing` through
  the same `preparationSucceeded` as any task (pinned in `clone-failure-propagation.test.ts`).
- **An older build keeps `defaultAgentId` and ignores the launch pair**, so it launches the terminal default, never a
  commandless dev3. Its renderer's whole-snapshot save drops the pair: the dev3 default is lost, not misapplied.
- **Until S3 lands, the variant's mode, account and model are stored but not used** (S3 reads them in `composer()`):
  the conversation still follows the global approvals toggle and its own composer pick.
- The import and the `harness-worktrees/` knowledge in `taskDirFor` and doctor are removed one release after the
  first release that contains the harness, once no imported task is still active.

## Alternatives considered

- **Keep harness-ness a creation-time task kind**: rejected by the user's ruling.
- **Register `builtin-dev3` in `DEFAULT_AGENTS`/`agents.json`**: older builds would keep it as a user agent and run its
  `baseCommand` in a terminal in the task's worktree (D5's DW3 risk).
- **Keep dev3 tasks in `harness-tasks.json` with variants**: a group split across two files; every reader still needs
  both.
- **Visible and inert while off**: rejected by the user in favour of hiding.
- **A composer account switch, or a last-pick memory for dev3**: rejected (account fixed per variant; no preset has a
  memory).
- **A "Runs in" switch on New Task, or a Launch dialog section of its own for dev3**: two launch paths, and dev3
  variants could not mix with terminal ones in one group.
- **dev3 in `defaultAgentId` itself** (the first S2 cut): every terminal reader (CLI agent spawn, the approval list,
  automations on "default", older builds) would have needed a dev3 guard, and an older build would run a missing command.
- **Launch a dev3 row with no account and fail at its first turn**: rejected in review-2583 W5; blocking says why up front.
- **dev3 shown disabled while the setting is off**: contradicts the "hidden completely" ruling and teaches a dead option.
