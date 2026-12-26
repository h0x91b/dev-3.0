# The UI thread hears of a chat only what it reads, in batches

## Context

No chat may make the window hang. With the harness in a process of its own its work is elsewhere, but its messages and its
history still reach dev3's main thread.

## Investigation

pi repeats a finished message in `message_end`, `entry_appended` and `turn_end`, and the whole run in `agent_end`; all of
it crossed to the host, which reads a few fields. A hostile chat with 200,000 streamed pieces blocked the main thread for
6 ms at most, since pushes to the view were already spaced. One 100 MB tool result blocked it for about 100 ms, and not
by its transport: the usage meter parses each stored line, and that line was 100 MB.

## Decision

- `harness/host-event.ts` strips each event in the worker to what the host reads. An update of a running tool carries the end of its output only.
- `harness/process-outbox.ts`, in the link thread, sends batches of at most 100 messages, one at a time: the next one goes
  when the main thread is through. While it waits, streamed text of a run is joined and an older tool update or heartbeat
  gives way to the newer. A run's messages keep their order.
- `harness/result-limit.ts` cuts the text of a tool result to a million characters before pi stores it. pi's own tools stop
  far below. Only an extension or an MCP server gets there, and no model takes that much. A codemode script still gets all of what its calls return.

## Risks

- Streamed text can come up to 16 ms later when the harness has its own process.
- A tool result over the limit is lost in its middle; the text says how much.

## Alternatives considered

- Read histories in a worker: every reader would become a message, and the giant line would still be stored and sent back to the model.
