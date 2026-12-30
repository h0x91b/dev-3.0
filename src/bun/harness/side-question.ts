/**
 * A request of dev3's own beside a turn: what the chat's last request sent, plus its reply and a question. Nothing of
 * it enters the conversation and no tool of it runs; the same prefix and account keep the prompt cache.
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { PiModule } from "./turn";
import { cacheSharedPrefix } from "./base-prompt";

type Runtime = Awaited<ReturnType<PiModule["ModelRuntime"]["create"]>>;

const TIMEOUT_MS = 60_000;

/**
 * Watches `runtime` for the session's own requests. The returned function asks; `spent` gets every response the provider
 * gave, for the meter. "": no whole answer, not retried (a rejected sign-in is still renewed and sent once more,
 * `provider-auth.ts`). Undefined: `stop` ended the question.
 */
export function sideQuestions(runtime: Runtime, sessionId: () => string | undefined) {
	const send = runtime.streamSimple.bind(runtime);
	let sent: Parameters<typeof send> | undefined;
	runtime.streamSimple = ((model, context, options) => {
		// pi's cache warmer replays a request with `disableContinuation`: that one is not the chat's.
		if (options?.sessionId && options.sessionId === sessionId() && !options.disableContinuation) sent = [model, context, options];
		return send(model, context, options);
	}) as Runtime["streamSimple"];

	return async (reply: AssistantMessage, question: string, stop: AbortSignal, spent: (response: AssistantMessage) => void): Promise<string | undefined> => {
		if (stop.aborted) return undefined;
		if (!sent) return "";
		const [model, context, options] = sent;
		const signal = AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT_MS)]);
		const given = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
		let answer = "";
		try {
			const stream = send(
				model,
				{ ...context, messages: [...context.messages, reply, { role: "user", content: question, timestamp: Date.now() }] },
				{
					...options,
					signal,
					maxRetries: 0,
					// It must not become the session's provider state: no Anthropic thread, no Codex WebSocket or its fallback.
					disableContinuation: true,
					transport: "sse",
					// Neither the meter nor an extension hears of it.
					onPayload: cacheSharedPrefix,
					onResponse: undefined,
					onProviderStreamEvent: undefined,
				},
			);
			const response = await Promise.race([stream.result(), given]);
			if (response) {
				spent(response);
				if (response.stopReason === "stop" && !response.content.some((block) => block.type === "toolCall")) answer = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
			}
		} catch {
			// No answer: the reply is filed as one without a line.
		}
		return stop.aborted ? undefined : answer;
	};
}
