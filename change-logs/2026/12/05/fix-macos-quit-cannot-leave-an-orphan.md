Short: macOS quit always ends the app

On macOS, `kill <pid>` and Ctrl+C now quit dev3 without the confirmation dialog. A quit that no window can confirm, for example while the window is reloading or frozen, completes after 15 seconds (60 when a window must reopen first) instead of leaving an invisible process. A second launch of the same build brings the running copy to the front, and another installed copy of dev3 on the same data shows one warning naming the process to quit. Dev builds and task-pane instances raise no warning.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2509)
