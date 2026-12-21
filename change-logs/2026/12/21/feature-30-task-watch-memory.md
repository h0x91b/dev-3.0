Short: Coordinators remember what they await

`dev3 task watch follow|unfollow|set|snooze|unsnooze|ack|show|forget` give a task durable memory about the tasks it watches: an expectation and next action, a next-check time, a hold (waiting on the user, on itself or someone else), a snooze that ends at its time or on the first new event, and per-event acknowledgment so only changes since the last look stand out. It lives in its own file per watching task, survives restarts and handoffs, never acts on its own and is never cleared by reading.
