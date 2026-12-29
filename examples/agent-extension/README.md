# TODO count — a sample agent part for Bobr, dev3's built-in agent

An agent-only extension: it adds a `count_todos` tool to the agent of every dev3 task (the ones that show a
conversation instead of a terminal), except tasks on someone else's code, such as PR reviews.

An agent part runs inside dev3 with no sandbox, so the consent dialog lists what it can do before you install it.
`dev3 extension dev` does not run an agent part, so its first run is a dev3 task after you install it.
Install: Settings → Extensions → **Install from folder or zip…** → pick this folder, or drop it on that page (desktop app only).
How it works and how to write your own: [`docs/extensions.md`](../../docs/extensions.md#the-agent-part-api-140).
