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
- **Lifecycle:** the parent's `abort()` stops its children first; each child has a wall deadline (20 min default, 60 max) and an idle deadline (10 min with no event while none of its tools runs). The parent's turn closes only after its children closed; a child dropped as interrupted, or still open after the drain, sets `childrenHung` on the result and the account worker is recycled like after a hung turn.
- **Models:** a child runs on the parent's model unless the call names one. Its runtime gets the same `prepareRuntime` (the ChatGPT list and floor), and a named model must be one the account itself signed in to (`signedInModels`), checked before any extension loads. The parent's model is one the Launch dialog listed; nothing re-checks it at turn time.
- **Approvals:** a child asks through its parent's live confirm: its `confirm` messages go out on the parent's run id tagged `subagent: {subagentId, label}`, the card says which subagent asks, and the parent's `answerConfirm` hands the answer to the child waiting on it (`SubagentPool.answerConfirm`). A `ConfirmQueue` shared by the turn and its children keeps one card open at a time, because the host holds one live confirm per task; a child stopped while queued gets `park` at once. Don't run blocks the calls and the child goes on without them. Unanswered, the batch parks: its calls terminate, so the one-shot child stops there, and the parent's tool result lists those calls and the siblings that waited with them. A child's park ends only that child, so the board moves the card back to running; the attention reason names the subagent. While a child waits for the user, queued or asked, its idle deadline pauses. The gate's `ask_user` exception checks the tool's identity, so a call merely named `ask_user` blocks nothing. A child that calls `ask_user` anyway calls a tool it does not have: with approvals off pi answers "not found" and the child goes on; in Ask mode the unknown tool is gated like any other, so it asks the user to run it: Don't run lets the child go on without it, and unanswered the child stops there. The spawn itself is ungated by identity (`UNGATED_TOOLS`), so its subagent id is normally the model's own tool call id (`subagent-<n>` when the provider sends none). A `subagent` call parked beside a gated sibling and then approved runs as `<id>:approved`, and approved calls run one after another, not in parallel.
- **Storage:** `<conversation folder>/subagents/<time>_<parent session id>-sub-<sha256(parent run id:spawn number)[:16]>.jsonl`, never derived from the tool call id alone, which providers may repeat or leave empty; a child whose session already exists is refused rather than appended to. The header's `parentSession` is `"../<parent file>"`: relative on purpose, so a moved data folder keeps the link, although pi itself writes an absolute path there and would resolve this one against the cwd (no dev3 reader follows it through pi). The parent's tool result keeps `details.sessionFile` relative to the folder and `details.usage = {input, output, cacheRead, cacheWrite, cost, priced, billing}`; the child decides `priced` and `billing` from its own model and credentials, and the meter adds a child's cost only when it is priced and billed per token. Nothing is renamed and the ledger format is unchanged.

## Risks

- A child shares its worker thread with that account's other turns; a child loading heavy extensions blocks them like any turn does.
- Parallel `worker` children share the worktree; keeping them on disjoint files is the parent model's job (the tool's guidelines say so).
- Parallel children that each need an approval queue behind one another; each child's confirm window starts only when its card shows.
- A child's bash still could run `dev3` lifecycle commands; only its preamble and `DEV3_SUBAGENT=1` stand against that.

## Alternatives considered

- **A pi process per child**, as in pi's example: ten times the memory per child and a second containment and approval stack.
- **The worker asking the host to start the child as its own turn:** reuses the host's per-run deadlines and confirm state, at the cost of cross-thread round trips and a parent–child link plus abort ordering in the host.
- **Parking the parent when a child needs an approval:** a disposed child cannot run an approved batch later; resuming the child's session in the next turn stays possible later, since its file is kept.
