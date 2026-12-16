Short: No crash on huge agent transcripts

Opening + Agent, completing a task, or searching conversations no longer crashes dev3 when a task's transcript is over 2 GB. Transcripts larger than 256 MB are now read as their first 20% and last 80%, and the retelling says how much of the middle was skipped.
