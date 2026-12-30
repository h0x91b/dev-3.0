Short: Subagents run on a lighter model

Worker, Scout and Vision now use the chat's own account and a lighter model unless you choose something else, so dev3 no longer asks who does a role before the first subagent: the newest Sonnet for a chat on Opus or Fable, the newest Sol for one on Astra, else the chat's own model. "Same as the chat" keeps them on the chat's model, for one chat or all. A choice you already saved stays. dev3 still asks before an API key pays, waits when the account is at its limit, and asks once which model Vision uses when that model cannot read images.

Contributed by @fallenfuzz (h0x91b/dev-3.0#3210)
