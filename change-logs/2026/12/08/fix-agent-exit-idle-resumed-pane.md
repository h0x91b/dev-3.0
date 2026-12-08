Short: agent exit closes idle resumed agents

`dev3 agent exit --agent <handle>` now closes an extra agent restored by `dev3 agent resume` right away instead of waiting out the 5-minute deadline, since a resumed agent sits idle at its prompt without ever reporting a turn end. The reply now says what the exit waits on (closing now, a running turn, or no turn report), and the new `--now` flag skips the wait.
