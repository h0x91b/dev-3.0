# Windows headless dev servers belong to the app

## Context

A Bobr task has no terminal to own its dev server. The POSIX run pipeline needs bash, process groups and a CLI log sink, none of which a Windows install can assume.

## Decision

The app starts system PowerShell without a profile. A fixed bootstrap waits on stdin; only after Job Object assignment and writing the run record does the app authorize the generated script. The app streams both pipes into the existing capped log writers and records the process exit code even when a script exits before the wrapper's final line.

## Risks

Closing the app ends Windows servers with it. A later app cannot adopt a disk PID or kill a process that reused it. Closing the job on shell exit also ends background children, before waiting for their output pipes to close.

## Alternatives considered

Assigning a running script to a job leaves a race for its first child. Killing a snapshot by PID can miss descendants and hit unrelated processes. The POSIX pipeline and Windows refusal of arbitrary script runs stay separate.
