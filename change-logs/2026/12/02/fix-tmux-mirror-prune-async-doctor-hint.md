Short: tmux mirror cleanup no longer stalls the app

The cleanup of old tmux bundle copies no longer freezes the app for up to two seconds on a busy Mac, because its process scan now runs in the background. `dev3 doctor` also stops saying a restart cannot help when folder access is denied, since restarting is exactly the fix for a terminal server started by an earlier dev-3.0 run.
