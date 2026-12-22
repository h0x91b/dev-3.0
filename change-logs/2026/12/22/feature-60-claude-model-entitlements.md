Short: Claude models your org blocks are greyed out

The launch picker now greys out Claude models the selected account's organization does not allow, with "Not on this account", instead of letting Claude Code swap in a different model. It reads the model access Claude Code caches for that login, and flags nothing when that cache is missing or unreadable.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2880)
