Short: Artifact size limits checked up front

`dev3 show-artifact` and `dev3 live publish` now check every bundled file against the artifact size limits before anything is sent or stored, and exit 55 with one message naming each offending file, its size and its cap (25 MB per file, 16 MB per clip, 48 MB for all clips, 100 MB in all). A new version of an artifact no longer stores a second copy of a large file that has not changed: it is hard-linked to the earlier version's copy.
