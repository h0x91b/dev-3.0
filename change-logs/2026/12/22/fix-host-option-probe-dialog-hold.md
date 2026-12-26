Short: Dialogs wait while Option is held

Agent dialogs now wait while the app sees Option held (on macOS it also asks the system) and for 15 seconds after an Option hold of 3 seconds or more is released, so dictated text lands first; a launch at the head of the queue opens within 9 minutes of arriving. With a window open, a launch whose dialog was never shown is no longer auto-approved, and one never shown that its CLI callers have all given up on is withdrawn, while a shown one stops counting down. A Cmd release also no longer forgets a modifier that is still held.

Contributed by @diverru (h0x91b/dev-3.0#2856)
