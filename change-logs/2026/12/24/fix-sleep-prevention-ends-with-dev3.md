Short: dev3 no longer blocks sleep after it stops

Stopping `dev3 remote`, or quitting the desktop app by a signal, an update restart or with the quit dialog turned off, no longer keeps the computer awake for up to an hour. On macOS the same holds when dev3 is killed.
