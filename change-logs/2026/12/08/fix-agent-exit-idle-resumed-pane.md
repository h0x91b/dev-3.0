Short: agent exit closes idle resumed agents

`dev3 agent exit --agent <handle>` now closes an extra agent restored by `dev3 agent resume` right away instead of waiting out the 5-minute deadline, since a resumed agent with turn hooks sits idle at its prompt without reporting a turn end. The reply now says what the exit waits on (closing now, a running turn, or no turn report), and the new `--now` flag skips the wait for an agent with no reported turn without ever cutting a running one.

Contributed by @nadavsheinbein (h0x91b/dev-3.0#2533)
