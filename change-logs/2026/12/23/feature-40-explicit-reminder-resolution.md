Short: Reminders wait for the real result

A `--remind-me-in` reminder no longer ends when the other agent merely writes "working on it": it ends only when that agent delivers its finished result with `--resolve <id>`, or when you cancel it. The agent gets both commands ready to use, one for progress and one for the result, and several requests to one agent are tracked separately. A terminal agent on Windows cannot be identified yet, so its result arrives but the reminder still fires.
