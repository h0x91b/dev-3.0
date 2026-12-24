Backend tests that wait on production delays now run on a self-advancing fake clock: the largest test file takes 5 seconds instead of 36, with the same 1223 tests.
