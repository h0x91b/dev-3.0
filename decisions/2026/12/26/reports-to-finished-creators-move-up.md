# Reports to a finished creator move up

## Context

A child is told to report to the task that created it. If that task is completed first, `dev3 message` refused the report, and a coordinator redirected such reports by hand.

## Decision

`src/bun/cli-socket/report-routing.ts` handles an immediate message to a finished task that is a creator, at any depth, of the sender. It goes to the first live creator above; one that cannot take it is skipped. Then it goes to the only live coordinator of the sender's board. With neither, or with several coordinators, it becomes a note on the sender's task and the user is called to it. The recipient reads who it was meant for, and the sender is told where it went. The nearest live creator comes before the board's coordinator because it delegated the work; usually it is that coordinator.

Any other message to a finished task is still refused. The sender's authority does not change with the recipient.

## Risks

A scheduled message whose recipient finishes before it is due is still dropped.

## Alternatives considered

Guessing among several coordinators, or reopening the finished creator: both act on work the user did not point at.
