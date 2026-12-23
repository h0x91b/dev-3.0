/**
 * Texts dev3 typed into a terminal for the user, waiting for that agent's own prompt-submit hook to report them. The
 * hook is the only proof the agent took one. In memory: after a restart such a send stays "typed, not confirmed".
 */
import { normalizeSubmittedPrompt, submissionMatchesTypedText } from "../../shared/agent-terminal-prompt";

export interface TypedOffer {
	taskId: string;
	/** Another conversation reporting the same words confirms nothing. */
	sessionId: string | null;
	text: string;
	submitted: () => void;
}

const LIMIT = 64;
let waiting: TypedOffer[] = [];

/** Registered before the first key, since the hook can fire at once. Returns how to stop waiting. */
export function awaitSubmission(offer: TypedOffer): () => void {
	waiting = [...waiting, offer].slice(-LIMIT);
	return () => {
		waiting = waiting.filter((entry) => entry !== offer);
	};
}

/** An agent may merge queued prompts into one, so a text inside a longer prompt counts, but never ahead of the exact one. */
export function noteSubmittedPrompt(taskId: string, prompt: string, sessionId: string | null | undefined): void {
	const here = waiting.filter((entry) => entry.taskId === taskId && (!entry.sessionId || !sessionId || entry.sessionId === sessionId) && submissionMatchesTypedText(prompt, entry.text));
	const exact = here.find((entry) => normalizeSubmittedPrompt(entry.text) === normalizeSubmittedPrompt(prompt));
	const found = exact ?? here[0];
	if (!found) return;
	waiting = waiting.filter((entry) => entry !== found);
	found.submitted();
}
