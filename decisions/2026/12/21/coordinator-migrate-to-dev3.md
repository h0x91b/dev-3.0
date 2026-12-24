# Coordinators default to dev3 and migrate in place

> Partly superseded on 2026-12-24 by `decisions/2026/12/24/coordinators-start-on-their-setting.md`: starts without a dialog use dev3 too, and the setting offers it.

> Partly superseded on 2026-12-21 by `decisions/2026/12/21/chat-permissions.md`. New and migrated native coordinators default to Bypass where allowed.

## Context

With Own harness on, a new coordinator should start on dev3, and a running terminal coordinator needs a visible way to move to dev3 without losing its card, worktree, panes or role. Unattended starts must not change agent or permissions behind the user's back.

## Investigation

Same-task chats (`same-task-harness-chats`) already offer a summarizing handoff and an explicit Make primary. Making a chat primary before its summary lands routes task messages to an agent that cannot answer yet, and a summary that lands after the user chose another primary must not take authority back.

## Decision

Only a dialog the user sees preselects dev3 (`coordinatorDialogDefault` in `src/shared/coordinator-launch.ts`, read by `LaunchVariantsModal` and the CLI approval push in `cli-socket/approvals.ts`). Pre-approved starts, unwatched auto-approvals and explicit `--agent/--config` keep the coordinator preset. The proposed mode is the user's own dev3 mode when dev3 is their launch default, otherwise Ask before changing tools.

Migrate to dev3 is `addHarnessChat({ handoff: true, migrate: true })`. It marks the chat `promoteOnHandoff: { from }`. `finishHandoff` reads the mark under the prompt ledger, clears it, and promotes only on a usable summary while the primary is still `from`. Any explicit Make primary clears every mark, and recovery after a restart clears the mark of an interrupted handoff. A second Migrate while one is summarizing returns that chat, and a primary chat refuses a new migration. Migrate always opens a new chat; the dialog has no harness picker and offers no existing chat.

## Risks

`from` alone cannot tell "back to the terminal by choice" from "never left it", which is why explicit choices clear marks instead of relying on the comparison. The mark is an additive optional field, so older builds ignore it and keep the terminal primary.

## Alternatives considered

Promoting immediately (the existing Make primary) leaves messages queued against an agent that has no context yet. Converting the task into a dev3 launch would orphan the terminal agent. Rewriting the coordinator preset setting would silently change unattended starts. Offering existing dev3 chats as a second migration path was built and dropped after user review: two paths in one dialog read as unclear, and Make primary on a chat tab already covers it.
