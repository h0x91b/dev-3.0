Short: No handoff typed into crashed launches

A peer-launch note is no longer typed into the shell when the launched agent dies at start, resumed conversations included, and the launching agent now gets a message that the launch failed. A resumed Claude session with no saved account now goes through Auto when Auto is on, instead of a hidden default account. Start Fresh (a fresh session without a conversation) now also routes through Auto, Codex included. A manual Resume Session of a pane with no saved account is refused with "no account available" when Auto has no room, where it used to run on the default login; only reopen falls back to a shell with the notice.

Contributed by @diverru (h0x91b/dev-3.0#2541)
