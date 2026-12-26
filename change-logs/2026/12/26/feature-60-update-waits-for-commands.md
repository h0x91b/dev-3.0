Short: Updates let long commands finish

An update that installs by itself now waits up to 10 minutes for the background commands of dev3 Agent chats, instead of 2, and restarts at once when they end earlier. The chats go on working meanwhile and pause only for the restart itself; the update popover says when only such commands hold it. When a restart does stop a command, the agent now gets the last lines of its output.
