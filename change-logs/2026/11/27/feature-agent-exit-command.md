Short: Extra agents can close themselves

New `dev3 agent exit` lets an extra agent end its own session, and lets the main agent close one by handle with `--agent <handle>`. The exit is deferred to the end of the agent's turn, the pane then closes, and a task note keeps the conversation id and the resume command. Settings → Tasks & Board can turn the confirmation dialog off. A task-addressed `dev3 message` is now refused when the main agent has exited, instead of going to an extra agent.

Contributed by @diverru (h0x91b/dev-3.0#2471)
