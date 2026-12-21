Short: Launches no longer stick at Preparing

A task whose agent is already running no longer stays in "Preparing / Launching terminal" when a bookkeeping step after the terminal starts stalls, and a slow tmux call there no longer tears the running agent down.
