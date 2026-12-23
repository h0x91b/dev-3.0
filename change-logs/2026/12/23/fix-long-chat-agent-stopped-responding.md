Short: Long dev3 Agent chats no longer die before replying

A dev3 Agent chat with a long history, a coordinator's above all, could think for a while and then fail with "The agent stopped responding" before it sent anything to the model. Listing the chat's skills for the Context tab looked up the same files on disk tens of thousands of times, which on a busy machine froze the agent longer than dev3 waits for it. Each file is now looked up once.
