Short: dev3 Agent chats with their own token limits start each turn faster

In a dev3 Agent chat with its own token limits, each turn looked up every model of the account one by one, and each lookup rebuilt the whole model list. The list is now read once, which saves about 0.17 s of CPU per turn.
