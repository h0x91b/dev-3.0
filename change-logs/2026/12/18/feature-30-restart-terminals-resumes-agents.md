Short: Restart terminals brings agents back

Restart terminals now resumes every task whose agent was running on the stopped tmux server — same saved panes, agent, config, account and conversation as Resume Session — two at a time, and reports in one toast how many came back and why any did not. The stale-server warning in the header shrank to a compact yellow "!" icon; its tooltip still explains the reason.
