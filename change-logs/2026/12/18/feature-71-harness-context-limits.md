Short: dev3 agents watch their context limits

A dev3 task's agent is now told when its context passes a soft limit (60% by default), pi compacts it past a hard limit (85%), and the agent can ask for a compaction itself, at most once per turn.
