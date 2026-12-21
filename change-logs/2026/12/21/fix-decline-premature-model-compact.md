Short: Agent compacts only near the limit

The dev3 harness agent's own compact request is now declined while the context still has room for a next step (16,384 tokens) below pi's real compaction point, or while its cleanup has not been measured by a reply yet, so a full summary runs only as a last resort. The agent is told how much room is left and to keep working; the user's /compact, pi's own limit and overflow recovery are unchanged.
