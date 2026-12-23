/**
 * The largest request a provider really took, learnt from its own refusal and kept per account: dev3's window for a
 * model may be above what this account's plan serves. A later turn, the model list and a new worker start from it.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** In the account's agent dir, beside pi's files; pi never reads it. */
export const CONTEXT_CAPS_FILE = "dev3-context-caps.json";
/** How long a refusal counts: a plan or the provider's limit may change, and one refused request finds out again. */
export const CONTEXT_CAP_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** A refusal that names no number: the window the ChatGPT backend suggests for GPT-6.3 Astra, which it does serve. */
export const CHATGPT_ASTRA_SUGGESTED_WINDOW = 272_000;
/** A smaller number in a refusal is not a context size worth believing. */
const MIN_CAP = 32_000;

type Caps = Record<string, { tokens: number; at: number }>;

function storedCaps(agentDir: string, now: number): Caps {
	try {
		const stored = JSON.parse(readFileSync(join(agentDir, CONTEXT_CAPS_FILE), "utf8")) as Caps;
		return Object.fromEntries(
			Object.entries(stored).filter(([, cap]) => typeof cap?.tokens === "number" && cap.tokens >= MIN_CAP && typeof cap.at === "number" && now - cap.at < CONTEXT_CAP_TTL_MS),
		);
	} catch {
		// Missing or damaged: nothing learnt yet.
		return {};
	}
}

/** The account's caps by `provider/id`, without the expired ones. */
export function readContextCaps(agentDir: string, now = Date.now()): Map<string, number> {
	return new Map(Object.entries(storedCaps(agentDir, now)).map(([key, cap]) => [key, cap.tokens]));
}

export function writeContextCap(agentDir: string, key: string, tokens: number, now = Date.now()): void {
	storeCaps(agentDir, { ...storedCaps(agentDir, now), [key]: { tokens, at: now } });
}

/** After a sign-in or sign-out of `provider`: what its last user's plan refused says nothing about the next one. */
export function forgetContextCaps(agentDir: string, provider: string, now = Date.now()): void {
	const caps = storedCaps(agentDir, now);
	const kept = Object.fromEntries(Object.entries(caps).filter(([key]) => !key.startsWith(`${provider}/`)));
	if (Object.keys(kept).length < Object.keys(caps).length) storeCaps(agentDir, kept);
}

function storeCaps(agentDir: string, caps: Caps): void {
	const file = join(agentDir, CONTEXT_CAPS_FILE);
	const temp = `${file}.${randomUUID()}`;
	try {
		writeFileSync(temp, JSON.stringify(caps), { mode: 0o600 });
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

/** `model` with its window no larger than the cap learnt for it. */
export function cappedModel<M extends { provider: string; id: string; contextWindow: number }>(model: M, caps: ReadonlyMap<string, number>): M {
	const cap = caps.get(`${model.provider}/${model.id}`);
	return cap !== undefined && cap < model.contextWindow ? { ...model, contextWindow: cap } : model;
}

/**
 * The window a context-overflow refusal proves, or null when it proves none below `window`. The provider's own number
 * wins. Without one, a request past the suggested window falls back to that, but never under what a reply already used.
 */
export function refusedWindow(error: string, sizes: { window: number; refused: number; accepted: number }): number | null {
	const named = error.match(/maximum context length(?: of| is)?\s*\(?([\d,]+)/i);
	if (named) {
		const tokens = Number(named[1].replaceAll(",", ""));
		return tokens >= MIN_CAP && tokens < sizes.window ? tokens : null;
	}
	const fallback = Math.max(CHATGPT_ASTRA_SUGGESTED_WINDOW, sizes.accepted);
	return sizes.refused > fallback && fallback < sizes.window ? fallback : null;
}
