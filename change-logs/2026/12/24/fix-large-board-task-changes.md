Short: Faster task changes on large boards

Changing a task on a board with thousands of tasks is several times faster: dev3 keeps the board in memory and reads the whole file again only when another process changed it. On a test board of 3,409 tasks, one change went from about 89 ms to 21 ms.
