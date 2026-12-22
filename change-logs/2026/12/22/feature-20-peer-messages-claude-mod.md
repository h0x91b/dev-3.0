Short: Agent messages no longer typed into Claude

Messages from other agents, scheduled ones included, now reach a Claude Code session through Claude's own API instead of being typed into its terminal, so they cannot mix with your draft or answer an open permission prompt. If Claude does not take a message, the sender is told so and nothing is typed; the same goes for a new Claude that started without dev3's plugin because of a policy or an error. Works in Claude Code 2.1.352 or newer, in sessions started or resumed after this update; other agents and older sessions work as before.
