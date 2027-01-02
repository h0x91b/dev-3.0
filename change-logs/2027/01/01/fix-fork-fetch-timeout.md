Short: Fork fetches no longer hang

When creating a review task from a fork, dev3 stops a stalled fetch after 30 seconds. The CLI waits for the result and reports that no task was created if the fetch fails.
