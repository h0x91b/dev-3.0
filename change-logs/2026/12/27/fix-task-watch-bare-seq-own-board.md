Short: Coordinators find their own tasks again

In dev3 Agent, a coordinator that follows, snoozes or updates `seq:N` now always reaches the task on its own board, instead of being refused when another project has a task with the same number. A task on another board is still named as `seq:<project>/N` or by its id.
