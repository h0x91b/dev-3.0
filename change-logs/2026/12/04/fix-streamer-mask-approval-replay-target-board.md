Short: Streamer mode masks approval dialogs at startup

In streamer mode, an approval dialog replayed when the app starts now waits for the project list, so a sensitive asking task is masked as it is on live pushes, and a cross-board ask no longer names a sensitive target board in its title. If the project list fails to load or never arrives, those dialogs mask every board instead of none.
