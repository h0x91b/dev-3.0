# Scheduled messages wait for a full inbox

A due message refused because a dev3 Agent inbox is full stays in the task's queue and is offered again on every tick, for up to 24 hours. Then it is dropped, and the agent that scheduled it gets the reason and the text back.

- **Only a full inbox is retried.** It empties by itself. A task that is closing, not started or gone does not start taking messages by waiting, so the sender hears of it at once.
- **No second copy.** The inbox refuses before it files anything, and files one message id once, so a repeated offer is safe even after a crash between filing and leaving the queue.
- **The 24 hours live in memory.** A restart starts them over. That may wait longer, but it never loses a message and adds no field to `tasks.json`.
- **Reply reminders wait too.** They are claimed off the queue before the hand-over, so a refused digest goes back on disk under the same lock, and the next tick composes it afresh: one resolved meanwhile is left out.
