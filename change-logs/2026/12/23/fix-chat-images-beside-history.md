Short: dev3 Agent chats keep images in separate files

A dev3 Agent chat kept every screenshot inside its history file, so a long chat could grow past 200 MB, most of it images the model no longer saw. Images now live in an `images` folder beside the history. An existing chat is converted the first time you send it a message; the agent and the chat view get the same images as before. An older dev3 still opens a converted chat, with a short text in place of each image.
