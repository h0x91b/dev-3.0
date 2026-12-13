Short: Doctor shows dev3 conversation sizes

`dev3 doctor --worktrees` now reports how much disk dev3 task conversations use, including the part that belongs to finished tasks. It also lists conversations no task record names, and `--prune-orphans` removes those once they have been unchanged for a day, and none while any task file cannot be read. A dev3 task's conversation is kept until the task is deleted, and the daily cleanup never removes one.
