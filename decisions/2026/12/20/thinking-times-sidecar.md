# Thinking times live in dev3's own file; tool times and exit codes are read from what pi stores

## Context

The workbench needs a duration and an outcome on each tool step and a "Thought for Ns" on each thinking block
(parity plan slice 6). The data has to reach both the stored transcript and the live turn.

## Investigation

pi 1.7 stores `durationMs` on every `toolResult` message (monotonic, `execute()` only) and sends it on
`tool_execution_end`; results stored before that carry none. pi's bash fails every non-zero exit and ends the result
with `Command exited with code N`; its `structuredContent.exit_code` is live only and never stored. pi stores no time
for a thinking block at all: an assistant message has only `timestamp` (request start) and `durationMs` (the whole
reply), and the session entry's own timestamp is when it was appended. The stream does carry `thinking_start` and
`thinking_end` per content index, and the OpenAI Responses adapter sends the start when reasoning begins.

## Decision

- `toolResultView` (`src/bun/harness/tool-view.ts`) takes pi's `durationMs` (stored on the message, or from the live
  event) and, for `bash`, an `exitCode`: 0 when the result did not fail, else the code on pi's last line; absent for a
  timeout, an abort or a call dev3 held back. The 0 is inferred, so a view shows `exit N` only with `isError`. dev3's approved runs record pi's `durationMs` in their custom message.
- Thinking is timed by the host on a monotonic clock (`performance.now()`) from `thinking_start` to `thinking_end` (`ThinkingClock` in
  `src/bun/harness/thinking-times.ts`), pushed as `thinking-done`, and appended at the reply's `message_end` to
  `thinking-times.jsonl` beside the session, keyed by the reply's `message.timestamp` and content index. The
  transcript reader attaches it by raw content index.

## Risks

A turn no dev3 watched (a crash before `message_end`, a subagent's own thinking) has no time; the field stays absent.
Two replies with the same millisecond `timestamp` in one task would share times: pi starts requests one after another,
so this is not expected. The time includes the provider's own pauses inside the block.

## Alternatives considered

- Deriving thinking time from entry timestamps: impossible, nothing marks where thinking ended.
- Writing the time into pi's session (a field on the thinking block, or a `custom` entry): a field on a content block
  could be sent back to a provider by an adapter that spreads blocks, and a `custom` entry sits in the tree that the
  edit-marker and context readers walk. dev3's own file is read by nothing older.
- A record in `runs.jsonl`: works (readers skip unknown types) but grows a file read on every state check.
