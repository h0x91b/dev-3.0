Short: MCP tools load on demand

dev3 Agent chats no longer send every MCP tool's definition with every request: the agent searches the tools of all your approved servers by need, loads several at once and unloads them when done. With ten servers of 20 tools each, the servers' share of a request drops from about 170 KB to 3 KB, and a chat starts without waiting for them to connect.
