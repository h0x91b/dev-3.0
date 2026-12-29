Short: PR notices no longer interrupt agents

A merged PR, a red CI run, a reminder, a Task Watch digest or a scheduled message no longer pulls a busy agent off its work: dev3 keeps it until the agent's turn ends and then sends everything that waited as one message, with only the newest state of each PR. It works the same in Codex and Claude Code terminals and in dev3 Agent chats, and a restart of dev3 loses nothing. Your own messages, your clicks, other agents' messages and the results of an agent's own background work still arrive at once.
