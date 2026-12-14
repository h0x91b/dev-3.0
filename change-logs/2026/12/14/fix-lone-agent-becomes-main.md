Short: Closing the first agent pane keeps the task reachable

A task whose first agent pane was closed while one `+ Agent` pane kept running now treats that agent as its main agent, so `dev3 message`, scheduled messages and replies reach it again instead of being refused. Agents started through a wrapper script that does not `exec` now get an `--agent` handle in `dev3 pane list` too.
