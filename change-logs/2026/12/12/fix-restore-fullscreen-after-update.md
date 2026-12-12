Short: Fullscreen survives updates and restarts again

A window that was fullscreen before an in-app update or a quit now reliably comes back fullscreen on macOS. The restore no longer waits for a page-load signal that was lost on about a third of launches, and it checks that fullscreen actually took and asks again if macOS ignored it.
