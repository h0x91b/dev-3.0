Short: Remote native terminals connect again

Fixed native task terminals staying blank over remote access: the browser now connects to each pane through its own origin instead of the host's 127.0.0.1 address.

Suggested by @gabor-rgb (h0x91b/dev-3.0#2911)
Contributed by @RamiNoodle733 (h0x91b/dev-3.0#2925)
