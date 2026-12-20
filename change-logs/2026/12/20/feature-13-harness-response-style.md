Short: Response style for dev3's own agent

dev3's own harness agent now prefers native inline UI blocks for structured information (status, metrics, comparisons, plans, test results) instead of waiting to be asked, and a new Response style setting in Settings → Agents picks how much: Minimal (mostly text), Balanced (the default) or Rich. A change applies from the agent's next reply without rewriting what the conversation already holds, and terminal agents are not affected. The style also comes back right after pi compacts the conversation on its own in the middle of a reply.
