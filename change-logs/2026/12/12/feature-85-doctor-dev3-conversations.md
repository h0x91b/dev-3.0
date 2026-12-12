Short: Doctor shows dev3 conversation sizes

`dev3 doctor --worktrees` now reports how much disk dev3 task conversations use, including the part that belongs to finished tasks. It also lists conversations whose task no longer exists, and `--prune-orphans` removes those. A dev3 task's conversation is kept until the task is deleted, and the daily cleanup never removes one.
