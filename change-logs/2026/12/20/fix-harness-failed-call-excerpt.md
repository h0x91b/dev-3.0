Short: Failed calls show what failed

A folded failed tool call in a dev3 conversation now shows the line that names the failure (a failing test, an error, an errno) instead of the first line it printed, which for a test run was often a passing test in red; a call that only exited non-zero says "exit N".
