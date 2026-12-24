Short: dev3 Agent runs background commands

dev3 Agent can start a server, a watcher or a long test run in the background and go on working: the command is listed above the message box with its running time, its output and a Stop button, and the agent hears the exit code and output by itself when it ends, also after its turn. Stopping the agent's turn leaves these commands running, and they never outlive dev3. Windows is supported in code but has not been tried on a real machine yet.
