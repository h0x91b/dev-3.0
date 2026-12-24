Short: Busy dev3 Agent chats survive

dev3 Agent chats on one account no longer all fail when that account's shared process is busy for more than ten seconds. After about ten seconds the chat says the agent is not responding, and Stop works right away; dev3 ends the agent only after a minute, together with the commands it was running. If the agent hangs twice in a row before it reaches the model, dev3 stops retrying and says so, and retries of several chats no longer start at the same moment.
