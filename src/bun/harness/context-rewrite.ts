import type { ContextWithSystemEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Messages = ContextWithSystemEvent["messages"];

/** The sessions with a request that did not go out as stored. */
const rewritten = new WeakSet<object>();

/**
 * Changes messages of every request and leaves the system messages where they stand. pi's `context` event does not: once a handler
 * of it returns any other message, all system text moves to the front and each later change of it re-sends the whole chat uncached
 * (`decisions/2026/12/28/context-handlers-keep-system-messages.md`).
 */
export function rewriteContext(pi: Pick<ExtensionAPI, "on">, rewrite: (messages: Messages, ctx: ExtensionContext) => Messages): void {
	pi.on("context_with_system", (event, ctx) => {
		const messages = rewrite(event.messages, ctx);
		if (messages.length !== event.messages.length || messages.some((message, index) => message !== event.messages[index])) rewritten.add(ctx.sessionManager);
		return { messages };
	});
}

/** Whether {@link rewriteContext} changed a request of this session: a build that used `context` for it sent its system text in front. */
export const contextRewritten = (sessionManager: object): boolean => rewritten.has(sessionManager);
