Short: Hundreds of agent chats at once

dev3 Agent chats no longer wait for each other when more than about 250 run at the same time: dev-3.0 now starts Bun with room for 2,048 open HTTP requests instead of 256, in the desktop app and in `dev3 remote`.
