/** How an agent names an image the user attached to its chat, so it can hand exactly that one to a `vision` subagent. */
export const CHAT_IMAGE_REF = /^img-[0-9a-f]{12}$/;

/** The words that stand before each attached image in the agent's context. */
export const chatImageLabel = (ref: string): string => `[chat image ${ref}]`;
