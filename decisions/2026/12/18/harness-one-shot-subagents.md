# One-shot subagents in dev3's own harness run as a child pi session in the parent's turn

## Context

H9 of the own-harness roadmap: a coordinator on the dev3 harness must delegate a self-contained piece of work to a disposable run with its own clean context and get back only the result. pi ships a reference subagent extension (`examples/extensions/subagent/`) that spawns a separate `pi` process per child.

## Investigation

- D1's measurements (`decisions/2026/12/09/own-harness-design.md`): 24 concurrent sessions in one bun process cost 298 MB against 114 MB for one, about 8 MB per extra session; a pi RPC child costs about 79 MB footprint and 230–320 ms warm start (1.8 s cold).
- dev3 bundles pi as a chunk with no CLI, so a process per child would need a new entry point plus the env, trust, privacy and approval plumbing rebuilt across a process boundary.
- pi runs the tool calls of one assistant message in parallel by default (`ToolExecutionMode` "parallel"), and its session header has `parentSession`.
- Every reader of a task's conversation folder (`isHarnessSessionFile`, `findHarnessSessionFile`, the conversation search locator) reads it non-recursively and matches by session id, and doctor ages a folder by walking it recursively.

## Decision

- **Where:** the `subagent` tool (`src/bun/harness/subagents.ts`, registered by `startHarnessTurn` in `turn.ts` for parent turns only) runs the child through `startHarnessTurn` itself, in the same account worker. Trust, `withoutCodeSettings`, foreign-code context filtering, the cancel guard and the trusted tier are therefore reused, never copied.
- **Contract:** one call is one child; parallelism comes from several calls in one message, capped at 4 live per turn (`SubagentPool`). Depth is 1 (no `subagent` tool and no `ask_user` in a child). Roles: `worker` (the parent's tools) and `scout` (read, grep, find, ls).
- **Lifecycle:** the parent's `abort()` stops its children first; each child has a wall deadline (20 min default, 60 max) and an idle deadline (10 min with no event while none of its tools runs).
- **Approvals:** a child's gated batch parks, which for a one-shot child means not run; the parent's tool result lists those calls. The spawn itself is ungated by identity (`UNGATED_TOOLS`), so a subagent id is always the model's own tool call id.
- **Storage:** `<conversation folder>/subagents/<time>_<parent session id>-sub-<sha256(toolCallId)[:16]>.jsonl`, header `parentSession: "../<parent file>"`; the parent's tool result keeps `details.sessionFile` relative to the folder and `details.usage = {input, output, cacheRead, cacheWrite, cost}` for the meter. Nothing is renamed and the ledger format is unchanged.

## Risks

- A child shares its worker thread with that account's other turns; a child loading heavy extensions blocks them like any turn does.
- Parallel `worker` children share the worktree; keeping them on disjoint files is the parent model's job (the tool's guidelines say so).
- In the Ask mode a child cannot change anything until live confirms reach it (H9 slice 2).
- A child's bash still could run `dev3` lifecycle commands; only its preamble and `DEV3_SUBAGENT=1` stand against that.

## Alternatives considered

- **A pi process per child**, as in pi's example: ten times the memory per child and a second containment and approval stack.
- **The worker asking the host to start the child as its own turn:** reuses the host's per-run deadlines and confirm state, at the cost of cross-thread round trips and a parent–child link plus abort ordering in the host.
- **Parking the parent when a child needs an approval:** a disposed child cannot run an approved batch later; resuming the child's session in the next turn stays possible later, since its file is kept.
