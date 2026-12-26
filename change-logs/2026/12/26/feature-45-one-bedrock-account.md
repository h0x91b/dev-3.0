Short: Add an Amazon Bedrock account once, use it in every agent

Settings → Accounts has an Amazon Bedrock block: pick an AWS profile, and Claude and Codex in the terminal and dev3 Agent can all run on it. If no Claude agent runs on Bedrock yet, dev3 adds one, "Claude · Bedrock", ready to launch. A favorite now remembers its account too. In dev3 Agent each Bedrock model is one row with its model region picked next to it, as in the terminal, and Australia and Canada joined the regions. When AWS refuses a model in one region, the chat says so and offers to try again in another one; when it rejects the account's keys, it says that instead. A chat also names the new account when the first reply on it failed.

Contributed by @fallenfuzz (h0x91b/dev-3.0#3142)
