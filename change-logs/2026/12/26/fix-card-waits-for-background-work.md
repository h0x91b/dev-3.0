Short: Cards wait for background commands

A dev3 Agent task stays in Agent is Working while a background command or a subagent it waits for still runs, and its card says which one and for how long. The result starts the next turn without a stop in Your Review, coordinators are not woken early, and a dev server started as a service does not hold the card. A card that has waited too long moves on and says that the command is still running.
