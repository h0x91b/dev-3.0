# Count awake time for Bobr turns and command handoff

## Context
On December 31 ten runs ended together after 673 seconds of sleep. Their run ends said `idle-deadline`, not `stoppedBy: user`. The host fired its overdue timers before a healthy worker could report progress.

## Investigation
Jumping the clock during a fake provider request reproduced the abort. Jumping during a foreground command also moved it to the background before its exit could arrive. A provider timeout is separate: pi can retry that request with the existing tool result.

## Decision
Sample `AwakeTime` on the existing host heartbeat and whenever a turn checks or sets a deadline. Skip long gaps without samples, whoever runs first after wake. Command handoff samples its own wait every five seconds; explicit command timeouts still apply. Keep the live turn, its lock and its Stop handling. Only the last interrupted message of a run with a recorded user Stop gets that attribution in `dev3 peek`.

## Risks
A long host freeze looks like sleep and extends these deadlines too. A frozen worker alone does not stop host sampling or the worker heartbeat checks. Short sleeps within the sampling tolerance count as elapsed time.

## Alternatives considered
Replaying a turn after an abort risks repeating work and signals an end to the board. Waiting for the asynchronous OS sleep probe lets an overdue timer win the race and depends on platform support.
