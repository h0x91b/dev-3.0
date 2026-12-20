Short: Updates no longer swap tmux's file

On macOS, an app update that ships the same tmux no longer changes the file the task terminals' tmux server runs. The server now runs from a copy of the app named after its tmux build, and an update reuses that copy instead of making a new one each time.
