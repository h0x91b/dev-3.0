Short: Claude accounts no longer stuck on sign-in

Claude sessions on a managed account no longer stop at "couldn't verify your sign-in": dev3 stopped linking Claude Code's transient lock and temp files from ~/.claude into account folders, and on startup and before each launch it removes such links whose target is already gone.
