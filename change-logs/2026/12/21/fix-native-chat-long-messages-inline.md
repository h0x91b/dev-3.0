Short: Long messages reach dev3 chats whole

A dev3 conversation now receives long messages, reviews and queued reminders as the full text instead of a "longer than one terminal read, read this file" pointer; terminal agents keep getting the file pointer, and a queued message follows the primary to whichever of the two it is when it fires. A task launched by a dev3 conversation is still asked to report as a file, now because the report outlives the session rather than because a long message could lose its head.
