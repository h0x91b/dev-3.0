Short: Voice dictation works in terminal panes

The macOS microphone entitlement is now signed as a real boolean instead of a string, which the hardened runtime treated as "not granted", so voice dictation and CLI voice input finally reach the microphone inside dev-3.0 terminal panes. The permission prompt keeps its readable description, now written into Info.plist before signing.

Suggested by @AI-Oversight (h0x91b/dev-3.0#2495)
