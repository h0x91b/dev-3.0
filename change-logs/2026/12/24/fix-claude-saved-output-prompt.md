Short: Claude no longer waits to read saved output

Claude Code agents no longer stop on a "permissions to edit ... sensitive file" prompt when they read their own saved command output with `sed` or `cp`. dev3 turns that request down at once and tells the agent which form needs no approval, so it carries on by itself; nothing new is allowed.
