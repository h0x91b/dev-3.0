> Superseded in part on 2026-12-23 by `decisions/2026/12/23/async-subagents.md`: a `subagent` call ends as it starts the child, so only `bash` is abortable. The child has a stop of its own, and a call inside it is bound by the child's id alone.

# Abort one running tool call, not the turn

## Context
The only way to stop a slow test suite or one stuck subagent in a dev3 Agent chat was Stop, which ends the whole turn, every sibling call of the batch included. pi passes one turn-wide `AbortSignal` to every tool's `execute`.

## Investigation
pi's `bash` already spawns `detached` (its own process group) and on its signal's abort calls `killProcessTree` (SIGSTOP then SIGKILL of the group on POSIX, `taskkill /F /T` on Windows), then throws its partial output with `Command aborted`. dev3's `subagent` tool stops its child turn when its signal aborts. So a per-call signal is all either needs. Both tools are built by dev3 itself (`createBashTool` into `customTools`, `subagentExtension`), so their `execute` can be wrapped without touching pi internals.

## Decision
`ToolCallAborts` (`src/bun/harness/tool-abort.ts`) wraps only `bash` and `subagent`: each call runs under `AbortSignal.any([turn, own])`, registered by tool call id. The host asks `abortToolCall(chat, runId, toolCallId[, subagentId])` (`conversation.ts`, then the worker op `abort-tool`); the run id must be the live one and the id must name exactly one running call. Whichever signal aborted first names the outcome, so the turn's Stop keeps its own path. A user-aborted call settles once as an ordinary tool result: partial output, then `USER_ABORTED_NOTE` ("do not run it again"), and `details.dev3UserAborted` for the view, live and stored. The batch then ends as usual, so checkpoints, planned restart and crash recovery see nothing new.

In the view, `AbortToolButton` sits beside the row's button (never inside it) on running `bash`/`subagent` rows of the running turn only (`ToolAbortRunContext`) and on a live child's steps (with `subagentId`); the row's state becomes `aborted`, which the public extension API reads as `failed`. Because pi stores a parallel batch's results only once every call ended, the conversation read now carries `runningToolResults`: without it a view opened mid-batch drew finished siblings as running, with an Abort.

## Risks
A process that leaves its process group (`setsid`, daemonizing) survives, as it does a turn Stop today. An extension tool that reads `ctx.signal` instead of its `execute` signal would not stop, which is why the set is closed. A provider repeating a call id within a turn makes that id unabortable (`ambiguous`), never the wrong call.

## Alternatives considered
Wrapping every tool by patching pi's `agent.state.tools`: private API and promises an Abort to tools that ignore the signal. Killing processes by name or pid from the host: cannot tell the call's process tree from the user's own. Ending the call's promise without cancelling: leaves the work running.
