Release builds now also retry, within the existing limit of 5 attempts, when Apple's timestamp server does not answer during code signing. Other signing failures still fail at once.
