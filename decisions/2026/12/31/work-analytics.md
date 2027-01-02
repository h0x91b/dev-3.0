# Count committed work, not approval clicks

## Context

Only New Task reported `task_created` to GA4, and `task_moved` can precede a failed write. The host knows what reached disk. Only a consenting window has a GA session.

## Investigation

On 2026-12-31 the GA4 `/debug/mp/collect` validator with `ENFORCE_RECOMMENDATIONS` returned `validationMessages: []` for a synthetic batch of `task_created`, `task_completed`, `agent_launched`, `first_project_added`, `first_task_created`, `first_agent_launched` and `first_task_completed`, and separately for a backdated `work_day`. This tests the schema, not ingestion.

## Decision

Count after insert verification, not replay of a create intent. Each new variant is a record; reusing the first is not. A completion is a transition under the board lock, reported only once the shared write succeeds, never an import already marked completed. Use the requester, not the approver: task-context CLI and coordinators are agents, accepted merge offers are people, unattended closure and recovery are automation.

`work-events.ts` queues only allowlisted facts, counting equivalent entries and handing out at most 1,000 at a time. Check consent before recording, claiming and sending. `work-history.ts` uses exclusive marker files in the data home, never task data. Only a fresh home qualifies for firsts; send an age range, never a timestamp or exact duration.

Report a local work day immediately once a person starts work (including first-screen starts). Otherwise wait for midnight and report the finished day at local noon without claiming current session time. The rolling week includes all work; a gap of at least 14 calendar days means a return. An existing install without a baseline starts as continuing.

## Risks

A quit before handoff, failed delivery or absence of a window can lose events. Skip backdates of 72 hours or more rather than pollute another date. Repeated events can be grouped within a claim; this is not an ordered audit log. A pre-existing data directory can undercount newcomers.

## Alternatives considered

Sending at the first automated launch would erase later human activity; waiting for tomorrow for everyone would bias the sample toward people who return. Persisting a task-level delivery log would retain far more detail than these reports need.
