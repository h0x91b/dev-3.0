Short: Bobr's scouts search without extra programs

Bobr's read-only subagents and its Reviewer can now search files by text and by name on a machine without `rg` and `fd`. Before, both searches failed there, and a read-only subagent has no shell to search with instead. With the two programs installed, search works as before.

Contributed by @fallenfuzz (h0x91b/dev-3.0#3338)
