Short: dev3 Agent turns start with less CPU

Starting a dev3 Agent turn, and reading an account's model list, now checks the account's sign-ins once instead of three or four times, which cuts that step from about 10 ms to 3 ms of CPU. The files are still read fresh each time, so a sign-in, sign-out, renewed token or changed model list acts on the next message as before.
