Short: One stuck chat spares the others

Running dev3 Agent chats now spread over up to 32 workers instead of sharing one per account, so a chat that hangs or crashes no longer ends its neighbours. Above 32 running chats they share workers evenly, and idle workers are closed again.
