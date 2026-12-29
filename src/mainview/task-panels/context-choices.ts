import { useCallback, useEffect, useMemo, useState } from "react";
import { type HarnessContextChange, type HarnessContextChoicesState, NO_CONTEXT_CHOICES, type PendingContextChoices, pendingContextChoices } from "../../shared/harness-context-choices";
import { approxTokens, type HarnessContextItem } from "../../shared/harness-context";
import type { HarnessConversationEvent } from "../../shared/harness-conversation";
import { HARNESS_EVENT } from "../harness/useHarnessConversation";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";

export interface ContextChoices extends HarnessContextChoicesState {
	pending: PendingContextChoices;
	/** One or more clicks, in order: each builds on the one before it. */
	change: (...changes: HarnessContextChange[]) => void;
	/** False until the stored choices are read: a switch drawn before that could show the wrong side. */
	ready: boolean;
}

const EMPTY: HarnessContextChoicesState = { chosen: NO_CONTEXT_CHOICES, applied: NO_CONTEXT_CHOICES };

/** What the user changed in this chat's context, kept in step with every window that shows it. */
export function useContextChoices(projectId: string, taskId: string): ContextChoices {
	const t = useT();
	const [state, setState] = useState<HarnessContextChoicesState | null>(null);
	useEffect(() => {
		let live = true;
		let pushed = false;
		setState(null);
		const read = () => {
			pushed = false;
			api.request.getHarnessContextChoices({ projectId, taskId }).then((next) => live && !pushed && setState(next), () => {});
		};
		const onEvent = (e: Event) => {
			const event = (e as CustomEvent<HarnessConversationEvent>).detail;
			if (!event || event.projectId !== projectId || event.taskId !== taskId) return;
			if (event.kind === "restarted") read();
			if (event.kind !== "context-choices") return;
			pushed = true;
			setState(event.choices);
		};
		read();
		window.addEventListener(HARNESS_EVENT, onEvent);
		return () => {
			live = false;
			window.removeEventListener(HARNESS_EVENT, onEvent);
		};
	}, [projectId, taskId]);
	const change = useCallback((...changes: HarnessContextChange[]) => {
		void (async () => {
			try {
				for (const each of changes) setState(await api.request.changeHarnessContext({ projectId, taskId, change: each }));
			} catch (error) {
				toast.error(t("contextPanel.changeFailed", { error: error instanceof Error ? error.message : String(error) }));
			}
		})();
	}, [projectId, taskId, t]);
	const known = state ?? EMPTY;
	const pending = useMemo(() => pendingContextChoices(known), [known]);
	return { ...known, pending, change, ready: state !== null };
}

/**
 * Tokens the provider reads again, outside its cache, because of the waiting changes; at most, since how much depends
 * on the model. A text added at the end costs nothing extra, one taken out costs what follows it, and the skill and
 * tool lists stand first, so changing them can cost everything: `total`, null when it is not known.
 */
export function pendingCacheCost(pending: PendingContextChoices, items: readonly HarnessContextItem[], total: number | null): number | null {
	if (pending.skillsListed.length || pending.servers.length || pending.tools.length || pending.extensions.length) return total;
	const after = pending.skills.map(({ skill, text }) => {
		const state = items.find((item) => item.section === "skills" && item.name === skill)?.skill;
		return text && state?.present ? state.after ?? 0 : 0;
	});
	return Math.max(0, ...after);
}

/** A skill's own text, in tokens: what loading it adds. */
export const skillBody = (item: HarnessContextItem): number => item.skill?.load ?? item.skill?.present ?? approxTokens(item.onDemandChars ?? 0);
