/**
 * How long Anthropic keeps what a request writes to its prompt cache: one hour in the user's chats, which pause between
 * messages, and pi's five minutes in a subagent, which does not. decisions/2026/12/28/one-hour-prompt-cache.md
 */
import type { HarnessTurnRequest } from "./protocol";
import type { PiModule } from "./turn";

type Session = Awaited<ReturnType<PiModule["createAgentSession"]>>["session"];
type Model = Pick<NonNullable<Session["model"]>, "provider" | "api" | "id" | "baseUrl"> & { promptCache?: { long?: number }; compat?: unknown };

/** The Claude models AWS lists with a one-hour lifetime, 4.5 and later: Bedrock refuses it for an older one. */
const BEDROCK_HOUR = /claude-(?:fable|opus|sonnet|haiku)-(?:4-[5-9]|[5-9])(?!\d)/;

/** Only Anthropic's own API and Bedrock: another service that speaks the same API may refuse it or bill it otherwise. */
export function takesHourCache(model: Model): boolean {
	if (model.api === "bedrock-converse-stream") return model.provider === "amazon-bedrock" && BEDROCK_HOUR.test(model.id);
	return model.api === "anthropic-messages" && model.provider === "anthropic" && model.promptCache?.long !== undefined &&
		(model.compat as { supportsLongCacheRetention?: boolean } | undefined)?.supportsLongCacheRetention !== false &&
		URL.parse(model.baseUrl)?.hostname === "api.anthropic.com";
}

/**
 * Asks for the hour on each of the chat's own requests, including copies, never on an empty start. It goes in before pi's cache warmer, which
 * then plans by the hour too; a summary's request names no session and stays uncached.
 */
export function keepCacheAnHour(pi: Pick<PiModule, "markRuntimeStreamFunction">, session: Session, runtime: Parameters<PiModule["markRuntimeStreamFunction"]>[1], subagent: HarnessTurnRequest["subagent"]): void {
	if (subagent && !subagent.fork) return;
	const { agent } = session;
	const stream = agent.streamFunction;
	agent.streamFunction = (model, context, options) =>
		stream(model, context, options?.sessionId === session.sessionId && takesHourCache(model) ? { ...options, cacheRetention: "long" } : options);
	// pi signs in by itself only through a stream it knows.
	pi.markRuntimeStreamFunction(agent.streamFunction, runtime);
}
