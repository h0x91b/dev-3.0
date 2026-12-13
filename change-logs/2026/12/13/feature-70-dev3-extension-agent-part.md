Short: Extensions can add tools to dev3 agents

A dev3 extension can now carry an agent part (`agent.js`, extension API 1.4.0): a pi extension that every dev3 task turn loads, except turns on someone else's code, and that gets a consent dialog spelling out it runs with no sandbox and can read account credentials and run commands without asking. It is pinned by its hash, and the agent's worker runs exactly the bytes it checked against that hash; a part that fails to load fails the turn with a Disable action that switches it off everywhere.
