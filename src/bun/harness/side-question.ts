/**
 * One request of dev3's own beside a turn: what the chat's last request sent, plus its reply and a question. Nothing of
 * it enters the conversation and no tool of it runs; the same prefix, options and account keep the prompt cache.
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { PiModule } from "./turn";

type Runtime = Awaited<ReturnType<PiModule["ModelRuntime"]["create"]>>;

const TIMEOUT_MS = 60_000;
/** Room for the thinking a model cannot leave out, and one line. */
const MAX_TOKENS = 4096;

/**
 * Watches `runtime` for the session's own requests. The returned function asks; `spent` gets every response the provider
 * gave, for the meter. It answers "" unless the answer is whole: no retry.
 */
export function sideQuestions(runtime: Runtime, sessionId: () => string | undefined) {
	const send = runtime.streamSimple.bind(runtime);
	let sent: Parameters<typeof send> | undefined;
	runtime.streamSimple = ((model, context, options) => {
		if (options?.sessionId && options.sessionId === sessionId()) sent = [model, context, options];
		return send(model, context, options);
	}) as Runtime["streamSimple"];

	return async (reply: AssistantMessage, question: string, stop: AbortSignal, spent: (response: AssistantMessage) => void): Promise<string> => {
		if (!sent || stop.aborted) return "";
		const [model, context, options] = sent;
		const signal = AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT_MS)]);
		const given = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
		try {
			const stream = send(
				model,
				{ ...context, messages: [...context.messages, reply, { role: "user", content: question, timestamp: Date.now() }] },
				// The turn's own retry and failure bookkeeping must not hear of this request.
				{ ...options, signal, maxTokens: MAX_TOKENS, maxRetries: 0, onResponse: undefined, onProviderStreamEvent: undefined },
			);
			const response = await Promise.race([stream.result(), given]);
			if (!response) return "";
			spent(response);
			if (response.stopReason !== "stop" || response.content.some((block) => block.type === "toolCall")) return "";
			return response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
		} catch {
			return "";
		}
	};
}
