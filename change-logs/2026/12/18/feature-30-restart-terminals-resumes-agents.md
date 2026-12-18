Short: Restart terminals brings agents back

Restart terminals now hibernates every task whose agent was running on the stopped tmux server, restarts tmux, then wakes them all again with their saved panes, agent, config, account and conversation, two at a time, puts working cards back in their column, and reports in one toast how many came back and why any did not. The stale-server warning in the header shrank to a compact yellow "!" icon; its tooltip still explains the reason.
