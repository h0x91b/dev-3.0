With many agent chats running, dev3 spends less of its main thread on side work: log lines are written by another thread, and the artifact starter is copied again only when its files changed.
