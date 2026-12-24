/**
 * Checks a whole request, the history plus what was just added to it, before it leaves (GPT-6.3 Astra on a ChatGPT
 * sign-in, Claude on a 1M window, and any model under the user's own token limits). pi checks the history alone before a new message joins it, so the two together could pass every limit.
 */
import { answerReserve } from "../../shared/harness-context-budget";
import type { PiModule } from "./turn";

type Session = Awaited<ReturnType<PiModule["createAgentSession"]>>["session"];
type Model = NonNullable<Session["model"]>;

/** pi's own auto-compaction, which it runs at this same place for a routed model; private in its types only. */
interface AutoCompaction {
	_runAutoCompaction(reason: "threshold", willRetry: boolean): Promise<boolean>;
}

const thousands = (tokens: number) => `${Math.round(tokens / 1_000)}k`;

/**
 * Its words match none of pi's overflow or retry patterns, so nothing answers it with another attempt.
 * Exported for that test.
 */
export function oversizedError(size: number, model: Pick<Model, "contextWindow" | "name">, compacts: boolean): string {
	const why = compacts ? "compacting the conversation did not make enough room" : "automatic compaction is off in this account's settings";
	return `This request is about ${thousands(size)} tokens. dev3 sends ${model.name} at most ${thousands(model.contextWindow - answerReserve(model.contextWindow))}, to leave room for the answer, and ${why}. Nothing was sent. Send a shorter message, or run /compact first.`;
}

/** What the session's next request holds, as pi counts it: the last reply's own usage plus an estimate of what came since. */
export function requestTokens(pi: PiModule, session: Session): number {
	const manager = session.sessionManager;
	return pi.estimateProjectedContextTokens(manager.buildSessionProjection(), manager.getBranch()).tokens;
}

/**
 * Before each request: past the compaction point it compacts, and past the window (less the room an answer needs) it
 * compacts once more and then refuses instead of sending. A compaction that already failed in this turn is not tried again.
 */
export function guardRequestSize(pi: PiModule, session: Session, applies: (model: Model) => boolean): void {
	let failed = false;
	session.subscribe((event) => {
		if (event.type === "compaction_end") failed = event.errorMessage !== undefined;
	});
	const prepareRequest = session.agent.prepareRequest;
	session.agent.prepareRequest = async (next, signal) => {
		const update = (await prepareRequest?.(next, signal)) || undefined;
		const model = session.model;
		if (!model || !applies(model)) return update;
		const settings = session.settingsManager.getCompactionSettings(model);
		const most = model.contextWindow - answerReserve(model.contextWindow);
		let size = requestTokens(pi, session);
		let ready = update;
		const compact = async () => {
			await (session as unknown as AutoCompaction)._runAutoCompaction("threshold", false);
			signal?.throwIfAborted();
			ready = (await prepareRequest?.(next, signal)) || undefined;
			size = requestTokens(pi, session);
		};
		if (!failed && pi.shouldCompact(size, model.contextWindow, settings)) {
			await compact();
			if (!failed && size > most) {
				// What pi keeps whole (~20k tokens back) holds one oversized older message: once more, keeping only the newest.
				session.settingsManager.applyOverrides({ compaction: { keepRecentTokens: 1 } });
				try {
					await compact();
				} finally {
					session.settingsManager.applyOverrides({ compaction: { keepRecentTokens: settings.keepRecentTokens } });
				}
			}
		}
		if (size > most) throw new Error(oversizedError(size, model, settings.enabled));
		return ready;
	};
}
