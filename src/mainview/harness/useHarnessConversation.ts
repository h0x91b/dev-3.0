import { useCallback, useEffect, useRef, useState } from "react";
import type { HarnessComposerChoice, HarnessConversation, HarnessConversationEvent } from "../../shared/harness-conversation";
import { api } from "../rpc";

/** The turn this view is watching: the prompt it sent and the replies streamed so far. */
export interface HarnessLiveTurn {
	runId: string;
	/** Empty when the view opened onto a turn already running: its prompt is in the transcript. */
	prompt: string;
	/** One entry per assistant message; the last one is still arriving. */
	replies: string[];
}

export interface HarnessTurnEnd {
	runId: string;
	outcome: string;
	error?: string;
}

export type HarnessConversationState =
	| { status: "loading" }
	| { status: "failed"; error: string }
	| { status: "ready"; conversation: HarnessConversation };

export const HARNESS_EVENT = "rpc:harnessConversationEvent";

export function useHarnessConversation(projectId: string, taskId: string) {
	const [state, setState] = useState<HarnessConversationState>({ status: "loading" });
	const [live, setLive] = useState<HarnessLiveTurn | null>(null);
	const [ended, setEnded] = useState<HarnessTurnEnd | null>(null);
	const generation = useRef(0);

	const reload = useCallback(async () => {
		const mine = ++generation.current;
		try {
			const conversation = await api.request.getHarnessConversation({ projectId, taskId });
			if (mine !== generation.current) return;
			setState({ status: "ready", conversation });
			setLive((current) => {
				const { runningRunId, runningReply } = conversation;
				// Opened mid-reply: start from what was streamed so far; the pushes that follow continue it.
				if (runningRunId) return current?.runId === runningRunId ? current : { runId: runningRunId, prompt: "", replies: [runningReply ?? ""] };
				return null;
			});
		} catch (error) {
			if (mine === generation.current) setState({ status: "failed", error: String((error as Error)?.message ?? error) });
		}
	}, [projectId, taskId]);

	useEffect(() => {
		setState({ status: "loading" });
		setLive(null);
		setEnded(null);
		void reload();
	}, [reload]);

	useEffect(() => {
		const onEvent = (e: Event) => {
			const event = (e as CustomEvent<HarnessConversationEvent>).detail;
			if (event.projectId !== projectId || event.taskId !== taskId) return;
			if (event.kind === "turn-started") {
				setEnded(null);
				setLive({ runId: event.runId, prompt: event.prompt, replies: [""] });
				return;
			}
			if (event.kind === "turn-ended") {
				setEnded({ runId: event.runId, outcome: event.outcome, error: event.error });
				// The stored transcript replaces the streamed text once it is read back.
				void reload();
				return;
			}
			setLive((current) => {
				if (!current || current.runId !== event.runId) return current;
				const replies = [...current.replies];
				if (event.kind === "assistant-delta") replies[replies.length - 1] += event.delta;
				else if (replies[replies.length - 1]) replies.push("");
				return { ...current, replies };
			});
		};
		window.addEventListener(HARNESS_EVENT, onEvent);
		return () => window.removeEventListener(HARNESS_EVENT, onEvent);
	}, [projectId, taskId, reload]);

	const setChoice = useCallback(
		async (choice: HarnessComposerChoice) => {
			const composer = await api.request.setHarnessComposerChoice({ projectId, taskId, choice });
			setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, composer } } : current));
		},
		[projectId, taskId],
	);

	return { state, live, ended, reload, setChoice };
}
