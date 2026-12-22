Short: Agent cleans context to its target

Once the built-in dev3 Agent passes its soft context limit (80% by default), it is now asked to keep clearing old output until the measured context is down to the target (40%), instead of the request vanishing as soon as it slipped back under 80%. The request survives new messages and restarts, says how many tokens are left, and pauses with a reason when nothing more can be cleared safely.
