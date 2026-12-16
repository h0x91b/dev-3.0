Short: Extension failures show their reason

Every failure of a third-party extension — a bundle that does not load, an apply() that throws once a board opens, a view that crashes while rendering, a callback that throws, an id dev3 refuses — is now reported to the app and shown in red under that extension's row in Settings → Extensions, with the slot and item that failed. An extension whose plugin fails after load is marked Failed to load instead of staying Active, and the app keeps the latest failure and a short history for a later `dev3 extension status`.
