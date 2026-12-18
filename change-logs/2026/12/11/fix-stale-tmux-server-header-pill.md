Short: Stale tmux server warning stays visible

When an update or reinstall replaces dev-3.0 under a running tmux server, macOS stops granting its task terminals access to Documents; dev-3.0 now detects that case and shows a "Restart terminals" warning in the header, re-checked every few minutes, on desktop, remote and mobile alike, instead of a one-time toast at launch. `dev3 doctor` flags the same case.

Contributed by @mcaldas (h0x91b/dev-3.0#2562)
