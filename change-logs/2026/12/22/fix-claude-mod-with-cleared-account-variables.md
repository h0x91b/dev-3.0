Short: Claude sessions take messages again

Claude sessions started or resumed under some account setups came up without dev3's message channel, so messages from other tasks were refused and the Send button on a message card only copied the text. The check before launch now clears the same variables the session itself does. Restart the agent in tasks that were already affected.
