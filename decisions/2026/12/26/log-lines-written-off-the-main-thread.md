# The app writes its log on another thread

## Context

Every log line was a synchronous append: 0.15 ms of the main thread in the middle case and up to 23 ms on a busy disk.
At 100 dev3 Agent chats that is thousands of lines a minute.

## Decision

- The app calls `writeLogOffThread()` at its start. An info or debug line is handed to the file system at once; lines
  that come while a write is under way go together in the next one, so they keep their order.
- A warning or an error is still written on the spot, with everything that waits. A quit calls
  `writeLogOnTheSpot()` first: it writes the rest and puts every later line on disk at once. The desktop app ends in
  Electrobun's native `_exit`, which runs no JavaScript "exit" listener, so relying on that listener lost the last lines
  of 8 quits out of 8.
- The CLI, workers and tests keep the synchronous append: they end too soon to leave a line behind.

A call now blocks for 0.05 ms in the middle case, most of it the console line.

## Risks

- A kill or a native crash can lose the info lines of the last moment.
- A warning can stand before the lines just ahead of it, and at an exit the last ones can appear twice.

## Alternatives considered

- A flush every 100 ms: cheaper still, but loses more before a crash, which is when the log matters most.
