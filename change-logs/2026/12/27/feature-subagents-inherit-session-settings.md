Short: Subagents run on the chat's model

Worker, Scout and Vision now run on the chat's own account, model and effort unless you choose a model for them, so dev3 no longer asks who does a role before the first subagent. A choice you already saved stays. A chat that pays by API key pays for its subagents the same way; dev3 still asks before a subagent uses a key its chat does not run on. It waits when the account is at its limit, and asks once which model Vision uses when the chat's model cannot read images.

Contributed by @fallenfuzz (h0x91b/dev-3.0#3210)
