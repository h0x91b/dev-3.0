Short: Task watch inside the dev3 Agent

A coordinator running on the dev3 Agent gets a native `task_watch` tool (list, changes, show, ack, snooze, set, follow) and, at the start of a turn, a short digest of only the unhandled changes in the tasks it watches — never the whole board, never repeated while nothing changed, and never for an event it already holds from a tool answer or an event wake. It answers from the same Task Watch snapshot and memory as `dev3 task watch`, and only a coordinator's own primary conversation gets it.
