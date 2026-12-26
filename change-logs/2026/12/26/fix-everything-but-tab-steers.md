Short: Only your Tab queue waits in dev3 Agent

Everything that reaches a working dev3 Agent now joins its running turn at the next step: PR and CI notices, the Commit, Create PR and Rebase buttons, a role change, Task Watch notices and messages without a known sender. They used to wait for the turn to end. "Rewrite simpler" and "Rewrite deeper" work while the agent is busy, and a message sent at the moment another turn starts is no longer refused. Only what you queue with Tab waits.
