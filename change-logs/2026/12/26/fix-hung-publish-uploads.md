Short: Canary updates no longer wait for GitHub

An upload that hangs while a build is published is now stopped after a time limit that fits the file's size and tried again with more time, up to four times in all. A Canary update reaches the app before its files are copied to the GitHub release page, so a slow page no longer holds it back. A Canary run that built nothing says so in its job list, and a failed one shows the command that publishes it again without building. The page is also refreshed when GitHub refuses to move its tag.
