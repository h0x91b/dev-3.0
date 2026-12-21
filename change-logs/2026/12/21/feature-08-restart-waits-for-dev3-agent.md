Short: Updates wait for dev3 Agent chats

Restarting dev3 to install an update no longer cuts off a working dev3 Agent: every app restart (the Update button, the update countdown, `dev3 update` on a headless server, its silent auto-update and the move to Applications) waits until every dev3 Agent chat in every project is done and nobody has typed for 30 seconds, then restarts once by itself. The Update chip shows what it waits for and offers Cancel Restart; terminal agents and idle chats never hold it up, and a message sent while the restart runs is queued and goes out once dev3 is back.
