Short: Name dev3 Agent from the CLI

`dev3 agent list` now shows dev3 Agent, and `--agent builtin-dev3` preselects it in the launch dialog on `task move`, `task create` and `task update --start-after`. When it is off, not signed in or cannot run the task, the command says why instead of calling the agent unknown.
