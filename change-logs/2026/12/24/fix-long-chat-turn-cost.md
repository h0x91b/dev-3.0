Short: Long dev3 Agent chats cost far less CPU per turn

In a chat that has run for days, listing its skills and adding up its tokens went through the whole history again on every turn, for each skill anew. Now the skills are worked out in one pass, and the token count reads only what was written since last time. Chats with the same skills also share what was read from the skill files.
