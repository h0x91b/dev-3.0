# One New Task intent survives a lost reply

## Context

A click before the current branch loaded started a second check before setting the busy flag. All checks shared a host promise, so two clicks could submit together and the first could miss branch confirmation.

## Investigation

On a large checkout, reading the branch took 11 ms and checking dirty files took nearly five seconds. On a synthetic 260-card board, stopping the host during lookup reproduced two creates 0.1 ms apart without a renderer long task.

## Decision

New Task shares the opening lookup and needs dirty status only for the non-base branch warning. A synchronous latch covers lookup and creation, and a dialog UUID is stored on the task under the insertion lock. The host publishes the card independently of the response so a closed or timed-out dialog is not responsible for board visibility.

## Risks

The retry guarantee lasts while the record remains on its project board. A deliberately reopened form starts another intent; existing tasks need no migration.

## Alternatives considered

A debounce cannot cover an arbitrarily late response. Matching text collapses intentional tasks, and an in-memory cache loses the key on host restart.
