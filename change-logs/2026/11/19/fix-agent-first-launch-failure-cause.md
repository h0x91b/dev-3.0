Short: Show why an agent failed to start

When an agent exits before it starts, the recovery screen shows its last output and exit code, and Resume starts it fresh on the task prompt instead of resuming a conversation that was never created. A conversation history that cannot be read now refuses the resume with the reason instead of silently switching conversations.

Contributed by @diverru (h0x91b/dev-3.0#2353)
