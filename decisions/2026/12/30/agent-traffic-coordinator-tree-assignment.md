# Agent traffic assigns multi-coordinator trees by lineage, then first coordinator writer

## Context

When a project has two or more coordinators, Experiment 2 of Agent traffic (`TrafficNodes`) lays out each coordinator as its own side-by-side tree (toggleable via the **Coordinator trees** canvas pill). Workers without a recorded coordinator parent (user-created or pre-lineage tasks) still need a deterministic tree so they do not all pool into a single unassigned block, while preserving the layout invariant that live messages never make cards jump around.

## Decision

`resolveProjectTrees` and `partitionTrees` in `src/mainview/components/agent-traffic/nodes-layout.ts` resolve every worker's coordinator assignment once across the project's full task set before splitting into visible bands, by two ordered rules:

1. **Recorded parent first:** walk `task.origin` upward to the nearest coordinator in the project.
2. **First coordinator writer:** without a coordinator ancestor, assign the card to the first coordinator that sent a message to it (`coordinator -> card`, never `card -> coordinator`). Peer propagation follows the same rule (recorded parent first, then globally earliest incoming `assignedWorker -> card` message), keeping quiet or parked intermediate senders in the graph so hiding them never shifts downstream workers.

First-contact timestamps are persisted in a durable per-project sidecar (`<project data dir>/message-first-contacts.json`, beside `messages/` so day-file retention and watchers stay untouched), backfilled once from all existing day-files on first read and returned alongside `AgentMessageLogPage` (`firstContacts`). `agent-traffic.ts` also merges `firstContacts` monotonically across refreshes. This decouples tree assignment from the 500-row paged view so live page eviction, page expansion, retention pruning, and time-window changes cannot move a card between trees. Toggling **Coordinator trees** resets `overviewMode` in `TrafficNodes` so the camera always refits instead of stranding a zoomed viewport over empty canvas.

## Risks

If a task's history predated both the message log and `task.origin`, or its sidecar was manually deleted after old day-files were already pruned, its tree falls back to the earliest remaining recorded contact.

## Alternatives considered

- **Assign by highest message count in the current window.** Rejected: a few live messages from a second coordinator moved a card between trees mid-watch and broke layout stability.
- **Assign only by `task.origin`, leaving all user-created tasks unassigned.** Rejected: user-created tasks handed to a coordinator would sit detached from the coordinator directing them.
