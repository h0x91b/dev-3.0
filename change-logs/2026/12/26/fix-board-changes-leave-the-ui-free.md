Short: Smoother UI on big boards

Changing a task on a very large board no longer holds up the interface: with a 33 MB board one status change takes about 1 ms of the app's main thread instead of about 5, and opening the board or reading it at startup no longer blocks for about a tenth of a second. The desktop app now loads the long texts of finished tasks when you open or search them, as the browser UI already did.
