# Agent traffic assigns multi-coordinator trees by lineage, then first coordinator writer

## Context

When a project has two or more coordinators, Experiment 2 of Agent traffic (`TrafficNodes`) lays out each coordinator as its own side-by-side tree (toggleable via the **Coordinator trees** canvas pill). Workers without a recorded coordinator parent (user-created or pre-lineage tasks) still need a deterministic tree so they do not all pool into a single unassigned block, while preserving the layout invariant that live messages never make cards jump around.

## Decision

`partitionTrees` in `src/mainview/components/agent-traffic/nodes-layout.ts` assigns each worker in a multi-coordinator band by two ordered rules:

1. **Recorded parent first:** walk `task.origin` upward to the nearest coordinator in the band.
2. **First coordinator writer:** without a coordinator ancestor, assign the card to the first coordinator that sent a message to it (`coordinator -> card`, never `card -> coordinator`). Peer propagation follows the same rule (recorded parent first, then earliest incoming `assignedWorker -> card` message).

`AgentTrafficScreen` passes the full loaded message history (`records`, not the window-sliced `timeRows`) as `historyRecords` into `TrafficNodes` and `layoutTraffic`, so later live messages and time-window changes cannot move a card between trees. Toggling **Coordinator trees** resets `overviewMode` in `TrafficNodes` so the camera always refits instead of stranding a zoomed viewport over empty canvas.

## Risks

Older message history loads in pages when the user opens a wider calendar range; if an earlier `coordinator -> card` message exists outside the initially loaded page, loading that older page can refine the card's initial tree once. This is preferable to letting every window change or live message count shift cards.

## Alternatives considered

- **Assign by highest message count in the current window.** Rejected: a few live messages from a second coordinator moved a card between trees mid-watch and broke layout stability.
- **Assign only by `task.origin`, leaving all user-created tasks unassigned.** Rejected: user-created tasks handed to a coordinator would sit detached from the coordinator directing them.
