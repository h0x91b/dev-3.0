Short: Reminder when an agent never answers

An agent that messages another task can add `--remind-me-in 1h`: if nothing comes back from that agent in time, dev3 reminds the sender once, with an optional private note (`--remind-me-text`) the recipient never sees. Any message back or `dev3 message --cancel` ends it, `dev3 message --list` shows every pending one apart from scheduled messages, and coordinators must choose a duration or `never` on each message to another task.
