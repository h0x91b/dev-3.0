# A coordinator's jobs show the launch dialog from the second one on

## Context

On his second walk the user liked that the first job starts at once, but the first screen's coordinator never showed that a task can run on another model or effort. Three more finds: a job in his own folder asked to be completed before it had answered; a real model answered a ready example itself, so no job appeared; and nobody could tell what completing removes.

## Decision

- **The first job starts at once, later ones open the ordinary launch dialog**, filled in, with 10 seconds that start once it is on screen (`coordinatorJobLaunchTimes`, `askJobLaunch`). It is the same request as any agent's launch, so the rules for typing, a hidden page, an absent user and "a touch stops it for good" are the same code. Only the pause before it shows is the short one (2 seconds instead of 15): the user has just sent the words it is about. The auto-approve time in Settings does not change it; the limit for a busy user does apply. `startJobsAtOnce` (the checkbox, and Settings) skips it.
- **The dialog comes when the job is asked for**, also when the job must wait for another one in the folder. The choice is kept in `Task.coordinatorJobLaunch` and used when its turn comes or it is started again.
- **"Not now" leaves the job on its card**, and the tool result tells the coordinator not to ask again. Only a start that failed counts as "Has Questions", not a job the user left for later. The coordinator's turn waits at most 2 minutes for the dialog.
- **Another agent may be picked.** dev3 cannot read an answer in a terminal, so that agent gets the usual handoff note and reports by itself.
- **A job in a folder of the user's own ends when its answer is delivered.** Nothing is removed there. Its prompt says so, and a request to complete it is refused with the same words, without a dialog. It stays open while it asks, runs something, holds unsent words or is open on somebody's screen; then seeing its card ends it, as before. In a git project the dialog stays and says what goes and what is kept.
- **A ready example that names work is started by dev3**, before the coordinator reads the words; its list of jobs then says so, and `start_job` refuses the same words while that job is open. "A question" and the user's own words stay the model's choice.

## Risks

- An example edited by one letter is the user's own text, so the model decides again.
- A second instance of dev3 on the same data that is older ignores `coordinatorJobLaunch` and starts a waiting job on the default.

## Alternatives considered

- **Tell the model more firmly to start a job:** it was told already, and answered by itself.
- **Ask when the waiting job's turn comes:** a dialog out of the blue, maybe while the user is away.
