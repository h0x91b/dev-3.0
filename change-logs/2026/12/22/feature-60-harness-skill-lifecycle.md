Short: dev3 Agent loads skills once

The dev3 Agent can now load, unload and pin skills by name. A skill whose text is already in the chat is not added again, a pinned one comes back after the context is cleaned up, and none of this makes the provider re-read the earlier conversation.
