/**
 * Where dev3's system text goes in pi's prompt. pi re-sends a whole section when any of it changes, so what changes during
 * a task, the user's profile and the task's notes, has sections of its own, and so do the working-update rules, which only
 * ordinary chats get and a task that becomes a coordinator loses; the rest stays in pi's `addendum`, ahead of
 * the project's instruction files. A section of ours never carries more than one source.
 */
import type { HarnessSystemPart, HarnessTurnRequest } from "./protocol";
import { NOTES_SECTION, PROFILE_SECTION, PROGRESS_SECTION } from "./system-cut";
import type { CountedMessage } from "./context-tokens";
import type { ExtensionFactory } from "./turn";

export function turnAddendum(request: HarnessTurnRequest, modelName: (provider: string, id: string) => string | undefined): HarnessSystemPart[] {
	const parts = request.appendSystemPrompt ?? [];
	if (!request.subagent || !request.model) return parts;
	// Resolve on each turn, never saving a previous route's identity in the child's request.
	const { provider, id } = request.model;
	const name = modelName(provider, id);
	const key = `${provider}/${id}`;
	const identity = `Your model: ${name && name !== id ? `${name} (${key})` : key}`.replace(/[\r\n]+/g, " ");
	return parts.map((part) => part.part === "subagent-preamble" ? { ...part, text: `${identity}\n${part.text}` } : part);
}

const OWN_SECTION: Partial<Record<HarnessSystemPart["part"], string>> = { progress: PROGRESS_SECTION, profile: PROFILE_SECTION, notes: NOTES_SECTION };

/** The parts pi's `addendum` holds, in order, and the text of each section of its own. */
export function systemSections(parts: readonly HarnessSystemPart[]): { addendum: string[]; sections: Record<string, string> } {
	const own = parts.flatMap(({ part, text }) => (OWN_SECTION[part] && text ? [[OWN_SECTION[part], text] as const] : []));
	return { addendum: parts.filter(({ part }) => !OWN_SECTION[part]).map(({ text }) => text), sections: Object.fromEntries(own) };
}

/** Puts the sections in as each run starts; pi tells the model of one that is gone since the last run. */
export function systemSectionsExtension(sections: Readonly<Record<string, string>>): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", (event) => {
			Object.assign(event.systemPromptOptions.sections, sections);
		});
	};
}

/**
 * Takes the profile out of the requests of a run it was withdrawn in, retries included: the run's own prompt was built
 * before. `withdrawn` is asked before each call until it says so; the next run's prompt has no profile to begin with.
 */
export function withdrawnProfileExtension(withdrawn: () => Promise<boolean>): ExtensionFactory {
	let gone = false;
	return (pi) => {
		pi.on("context_with_system", async (event) => {
			gone ||= await withdrawn();
			return gone ? { messages: withoutProfile(event.messages as unknown as CountedMessage[]) as unknown as typeof event.messages } : undefined;
		});
	};
}

function withoutProfile(messages: readonly CountedMessage[]): CountedMessage[] {
	return messages.flatMap((message, index) => {
		if (message.role !== "system" || !message.sections || !(PROFILE_SECTION in message.sections)) return [message];
		const { [PROFILE_SECTION]: _profile, ...sections } = message.sections;
		const empty = Object.keys(sections).length === 0 && !(message.content as string | unknown[] | undefined)?.length && !message.toolsAdded?.length && !message.toolsRemoved?.length;
		return empty && index > 0 ? [] : [{ ...message, sections }];
	});
}
