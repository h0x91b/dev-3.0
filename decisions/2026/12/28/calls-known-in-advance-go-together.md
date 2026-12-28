# Calls known in advance go into one message

## Context

On `gpt-6.3-astra` a dev3 Agent needed 53 model calls for a task Codex CLI did in 39.5, at about 40% more list price. Half of the gap was those calls: one file per `read`, one file per `edit`, dev3's own commands alone. Every call reads the whole chat again.

## What was checked

Nothing in the harness stops parallel calls. The request carries `parallel_tool_calls: true`, pi runs the calls of one message at the same time and sends all results in one request. In one clean run the model sent up to six calls together (43 model calls), in the other never (63). It can; nothing told it to, and pi's "Use read to examine files instead of cat or sed" pointed the other way.

## Decision

- That rule is replaced: calls that do not wait for each other go into one message, and several quick reads may share one shell command.
- dev3's own small commands join a call the agent makes anyway.
- No `edit` for several files: edits of different files in one message save the same model call, and each still reports its own failure.

## Risk

A few files are read for nothing. Whether the sentence changes the number of calls is not measured yet: the quality series compares it with the earlier text.
