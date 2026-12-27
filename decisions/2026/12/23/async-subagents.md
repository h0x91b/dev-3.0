Partially superseded on 2026-12-27 by `decisions/2026/12/27/subagents-go-on-after-a-restart.md`. A child at work pauses for a restart as a chat does and goes on afterwards, also after a crash.
Extended on 2026-12-25 by `decisions/2026/12/25/subagents-say-when-they-wait-for-an-account.md`: the call's answer waits up to 2 seconds to say whether the child starts or waits for the user.
Extended on 2026-12-25 by `decisions/2026/12/25/write-to-and-continue-subagents.md`: the parent can write to a child, stop it, and continue one that ended, a crashed one included.
Partially superseded on 2026-12-23 by `decisions/2026/12/23/manual-restart-parks-agents.md`. A child that has not started when a person asks for a restart is kept on disk and starts after it, without holding a lease.

# Subagents run beside the parent's turn, and each result comes as a message of its own

## Context
The `subagent` tool of dev3 Agent ran its child inside the call. A batch of five therefore returned only when the slowest ended, the parent could not work meanwhile, and Stop, an app update or the turn's end all had to wait for or kill the children with the parent.

## Decision
A child is a run of its own that the **host** owns; the parent's turn only asks for it.

- **Dispatch.** The tool checks its arguments in the worker and asks the host (`onSubagent`, op `subagent-reply`). `SubagentDesk.launch` (`src/bun/harness/subagent-desk.ts`) writes `subagent-started` and answers at once with a handle (`sub-<8 hex of the id>`), so a child that ends before the parent reads the answer already has the id its result names. `SubagentDesk.run` is the one place a child starts working.
- **Limits, per chat.** 6 run at a time and more queue in launch order; 24 may be outstanding, past which a launch is refused. A slot is not held by the parent.
- **Delivery.** `subagent-ended` (the first one wins) carries a notice id, and the result reaches the agent the way its answered questions do: steered into the running turn at the next step, or as the turn that wakes an idle parent. A notice is told once: a run that took it records it (`inbox`, `told` or `steer`). Several results may share one step, up to 100k characters. The text says what it is: a subagent's own output, which answers no question and approves nothing, in a block its content cannot close.
- **A failed parent turn.** Results wait for the user's next message or Retry. pi stores a message before it asks the model, so a result only failed runs took and the session lacks goes again under a new notice (`lostSubagentResults`); one the session holds is `subagent-told`.
- **Stop.** The user's Stop of the turn, "stop all" while the parent is idle, an edit of the message that started them, a Restart of the chat and the task's teardown stop children *quietly*: nobody is woken, and the agent hears of it with the next message (after an edit: never). Stopping one child, or all beside a running parent, tells the agent at once. A child that finished before the stop reached it keeps its answer.
- **Approvals.** A child asks under its own name, also after its parent's turn ended, and its card is answered to its own run. One confirm queue per chat keeps one card open. The board card stays on the user while a child asks, through its parent's end and later turns. The user's change of permissions reaches running and queued children.
- **Restart.** Each child holds a lease of the restart gate until its result is handed on. That wait is bounded: 2 minutes for an unanswered approval, 10 for silence, 20 by default and 60 at most for the whole child, 10 s to stop.
- **Death of dev3.** Children are not resumed and not started again: nobody knows what they already did. The next look at the chat ends each as `interrupted`, with the usage its session holds, and says so to the agent.
- **The card** stays In Progress while children work, so nothing offers to finish or merge the task.
- **Spend.** What a child spent enters the parent's session as `usage` entries (`dev3-subagent`), written beside the message that brings its result. That is the one source for `/usage`, the turn's numbers and an edit. A subscription's or an unpriced model's list price is not counted.

## Risks
- A chain of wakes is bounded only by the children the agent really starts and the 24 limit.
- Children share their chat's worker thread (`decisions/2026/12/24/harness-worker-pool.md`), its rate limits and the worktree; keeping them on disjoint files is still the parent model's job.
- A child's spend shows once its result is delivered, not while it works.
- While an update waits, a parent paused at a batch boundary stays paused until its children end.
- A reused pid can make another dev3's dead child look alive, for 12 hours at most.

## Alternatives considered
- **Children in the worker, detached from the call:** the worker would need the ledger, the gate and the wake, all of which the host has.
- **A `wait` or `join` tool:** brings back waiting for the slowest and spends calls on polling.
- **Resuming a child after a crash:** repeats side effects nobody can check. A planned update waits instead.
- **Results as the late output of the launch call:** a provider takes one result per call, and the call has long ended.
