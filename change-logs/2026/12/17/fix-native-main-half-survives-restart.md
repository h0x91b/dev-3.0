Short: Main-half layout survives restart

On the native terminal backend the main agent's left-half layout is now saved with the pane set, so after an app restart a window dev3 cut is still re-cut when panes open or close, instead of being treated as rearranged by hand.

Contributed by @diverru (h0x91b/dev-3.0#2655)
