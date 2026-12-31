Short: Dry runs respect JSON support

Single-task previews now reject `--json` when the command itself would reject it. This affects `note add`, label changes, `task update` and `task move`.
