Short: Packaged Bun runtime upgraded to 1.4.5

The app now packages Bun 1.4.5 instead of 1.3.14, which fixes a heap corruption in threadsafe FFI callbacks that could crash the desktop app after long sessions. Electrobun's native callbacks are patched to accept the strings Bun 1.4 passes for C-string arguments, and every CI and release job builds with the same Bun.

Suggested by @diverru (h0x91b/dev-3.0#2538)
