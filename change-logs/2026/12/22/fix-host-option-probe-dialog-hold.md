Short: Dialogs wait while Option is held

Agent dialogs now wait while the app sees Option held, including when the window missed the key press (on macOS it asks the system while a dialog waits), and for 15 seconds after Option or another key held for a second or more is released (a launch request is held back past its 45-second limit while Option stays down), so dictated text lands first. A Cmd release also no longer forgets a modifier that is still held.

Contributed by @diverru (h0x91b/dev-3.0#2856)
