Short: Restart terminals only on tmux version change

The "Restart terminals" warning in the header now appears only when the running tmux server is a different tmux version than the one dev-3.0 uses, so updates and fresh builds that merely replace the tmux file no longer ask you to restart every task terminal.
