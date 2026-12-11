Short: Linux updates stick across restarts

On Linux the in-app update now replaces the bundle dev3 is actually running from, so the app menu entry and `dev3 gui` start the updated version instead of the old one; installs already split by an earlier update are pointed back at the newest bundle on the next start.

Suggested by @gonpra (h0x91b/dev-3.0#2553)
