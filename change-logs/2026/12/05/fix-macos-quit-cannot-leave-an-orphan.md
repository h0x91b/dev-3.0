Short: A quit on macOS always ends the app

On macOS, `kill <pid>` and Ctrl+C now quit dev3 without the confirmation dialog, as they already did in development. A quit that no window can confirm, for example while the window is reloading or frozen, completes after 15 seconds instead of leaving an invisible process. A second launch of the same build brings the running copy to the front, and a different build on the same data warns which process to quit.
