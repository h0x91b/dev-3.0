import type { Dev3Mode } from "../../shared/dev3-agent";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
	HarnessBlock,
	HarnessModelRef,
	HarnessThinkingLevel,
	HarnessConversation,
	HarnessConversationEvent,
	HarnessToolResult,
	HarnessTurnStats,
	HarnessUserPart,
	HarnessQuestion,
} from "../../shared/harness-conversation";
import { MAX_RUN_STARTS } from "../../shared/harness-conversation";
import { api } from "../rpc";
import { pendingDecisions, publishDecisionCount } from "./decision-count";

/** A streamed block: a tool's output and result live in the tools overlay, keyed by its call id. */
export type HarnessLiveBlock = Exclude<HarnessBlock, { kind: "tool" }> | Omit<Extract<HarnessBlock, { kind: "tool" }>, "result">;

/** The turn this view is watching: the prompt it sent and the blocks streamed so far, in pi's order. */
export interface HarnessLiveTurn {
	runId: string;
	/** Empty when the view opened onto a turn already running: its prompt is in the transcript. */
	prompt: string;
	/** The host's split of a turn it delivered from the inbox: who sent each piece. */
	parts?: HarnessUserPart[];
	/** How many images its prompt carries (A1). */
	images?: number;
	blocks: HarnessLiveBlock[];
	/** The last text or thinking block is still arriving; a delta of its kind continues it. */
	open: boolean;
	/** When the host started it (`turn-started.at`); absent when the view opened onto it mid-run (the ledger says then). */
	startedAt?: string;
	/** A `/compact` turn: it summarizes the conversation, it answers no message. */
	compact?: boolean;
	/** The user's edit: the stored message it replaces, hidden with everything after it while the turn runs. */
	replaces?: string;
	/** Messages the user steered into it that pi took in, each after the blocks streamed before it. */
	steers?: HarnessLiveSteer[];
	/** The `ask_user` question it was sent beside: it keeps waiting while the turn runs. */
	question?: HarnessQuestion;
}

/** A steer the running turn took in: it shows between the blocks, where the agent read it. */
export interface HarnessLiveSteer {
	id: string;
	/** How many of the turn's blocks streamed before it. */
	after: number;
	prompt: string;
	parts?: HarnessUserPart[];
	images?: number;
	at: string;
}

/** A delivered steer joins the live turn once, after what streamed so far; the next block starts after it. */
export function addSteer(turn: HarnessLiveTurn, steer: Omit<HarnessLiveSteer, "after">): HarnessLiveTurn {
	if (turn.steers?.some((known) => known.id === steer.id)) return turn;
	return { ...turn, open: false, steers: [...(turn.steers ?? []), { ...steer, after: turn.blocks.length }] };
}

/** What the pushes said about one tool call: its running output, then its result. */
export interface HarnessToolLive {
	tail?: string;
	result?: HarnessToolResult;
}

/** One delta into the live blocks: it continues the open block of its kind, or starts the next one. */
export function appendDelta(turn: HarnessLiveTurn, kind: "text" | "thinking", delta: string): HarnessLiveTurn {
	const last = turn.blocks[turn.blocks.length - 1];
	if (turn.open && last?.kind === kind) return { ...turn, blocks: [...turn.blocks.slice(0, -1), { ...last, text: last.text + delta }] };
	return { ...turn, blocks: [...turn.blocks, { kind, text: delta }], open: true };
}

/** The thinking that just streamed ended: its time goes on the last thinking block, added up when two streamed as one. */
export function endThinking(turn: HarnessLiveTurn, durationMs: number): HarnessLiveTurn {
	const last = turn.blocks[turn.blocks.length - 1];
	if (last?.kind !== "thinking") return turn;
	return { ...turn, blocks: [...turn.blocks.slice(0, -1), { ...last, durationMs: (last.durationMs ?? 0) + durationMs }] };
}

/**
 * The running turn's numbers as the host last pushed them, and when they arrived (`performance.now()`): the live clock
 * ticks on from there, never from a wall-clock start, so a remote browser with a skewed clock still shows the right time.
 */
export interface HarnessLiveStats {
	runId: string;
	/** Null until the host's first push: the turn has just started. */
	stats: HarnessTurnStats | null;
	receivedAt: number;
}

export interface HarnessTurnEnd {
	runId: string;
	outcome: string;
	error?: string;
	/** The agent extension whose failed load stopped the turn. */
	extension?: { id: string; name: string };
	/** The prompt never reached the model: the message the user sent was not sent. */
	notRun?: boolean;
}

export type HarnessConversationState =
	| { status: "loading" }
	| { status: "failed"; error: string }
	| { status: "ready"; conversation: HarnessConversation };

export const HARNESS_EVENT = "rpc:harnessConversationEvent";

/** The turn running now: the host's record, or one pushed since the conversation was read. */
export function runningRunIdOf(conversation: Pick<HarnessConversation, "runningRunId">, live: HarnessLiveTurn | null): string | null {
	return live?.runId ?? conversation.runningRunId;
}

export function useHarnessConversation(projectId: string, taskId: string) {
	const [state, setState] = useState<HarnessConversationState>({ status: "loading" });
	const [live, setLive] = useState<HarnessLiveTurn | null>(null);
	const [ended, setEnded] = useState<HarnessTurnEnd | null>(null);
	const [tools, setTools] = useState<Record<string, HarnessToolLive>>({});
	const [liveStats, setLiveStats] = useState<HarnessLiveStats | null>(null);
	const generation = useRef(0);
	// A mode push can overtake a transcript read or a settings RPC, even during the initial load.
	const latestMode = useRef<{ mode: Dev3Mode } | null>(null);
	const applyMode = useCallback((mode: Dev3Mode) => {
		latestMode.current = { mode };
		setState((current) => {
			if (current.status !== "ready") return current;
			const { conversation } = current;
			return { ...current, conversation: { ...conversation, composer: { ...conversation.composer, mode } } };
		});
	}, []);
	const historyGeneration = useRef(0);
	const active = useRef<string | null>(null);
	const retired = useRef(new Set<string>());
	const newest = useRef(0);
	const retire = (runId: string) => {
		const ids = retired.current;
		ids.add(runId);
		if (ids.size > MAX_RUN_STARTS) ids.delete(ids.values().next().value!);
	};

	const reload = useCallback(async (historyOnly = false) => {
		const mine = historyOnly ? generation.current : ++generation.current;
		const history = ++historyGeneration.current;
		const previousRun = active.current;
		const revision = latestMode.current;
		try {
			let conversation = await api.request.getHarnessConversation({ projectId, taskId });
			if (mine !== generation.current) return;
			if (historyOnly) {
				if (history !== historyGeneration.current || previousRun !== active.current || conversation.runningRunId !== previousRun) return;
				const { messages, truncated, runStarts, runStats } = conversation;
				setState((current) => current.status === "ready"
					? { ...current, conversation: { ...current.conversation, messages, truncated, runStarts, runStats } }
					: current);
				return;
			}
			if (latestMode.current && latestMode.current !== revision) {
				conversation = { ...conversation, composer: { ...conversation.composer, mode: latestMode.current.mode } };
			}
			// A retry can start while the initial read is pending. Keep the transcript
			// from that read without replacing the new run, its stats or its deltas.
			const superseded = active.current && active.current !== previousRun && active.current !== conversation.runningRunId;
			if (!superseded) active.current = conversation.runningRunId;
			else if (conversation.runningRunId) retire(conversation.runningRunId);
			for (const [id, at] of Object.entries(conversation.runStarts ?? {})) {
				if (id !== active.current) retire(id);
				newest.current = Math.max(newest.current, Date.parse(at) || 0);
			}
			if (conversation.recovery) retire(conversation.recovery.runId);
			if (superseded) {
				setState({ status: "ready", conversation: { ...conversation, runningRunId: null, runningMessage: null, recovery: undefined, interrupted: false } });
				return;
			}
			setState({ status: "ready", conversation });
			setLive((current) => {
				const { runningRunId, runningMessage, runningCompact, question } = conversation;
				// Opened mid-message: start from what was streamed so far; the pushes that follow continue it. A turn sent
				// beside the question keeps its card.
				if (runningRunId) return current?.runId === runningRunId ? current : { runId: runningRunId, prompt: "", blocks: runningMessage ?? [], open: true, ...(runningCompact ? { compact: true } : {}), ...(question ? { question } : {}) };
				return null;
			});
			// Results are in the transcript now; only a running turn's tools still need the overlay, seeded with the
			// calls of its batch that ended before this read. A push already here is newer and wins.
			if (!conversation.runningRunId) setTools({});
			else if (conversation.runningToolResults) {
				const ended = conversation.runningToolResults;
				setTools((current) => {
					const next = { ...current };
					for (const [id, result] of Object.entries(ended)) next[id] = { ...next[id], result: next[id]?.result ?? result };
					return next;
				});
			}
			const { runningRunId, runningStats } = conversation;
			setLiveStats((current) =>
				!runningRunId ? null : current?.runId === runningRunId && current.stats ? current : { runId: runningRunId, stats: runningStats ?? null, receivedAt: performance.now() },
			);
		} catch (error) {
			if (!historyOnly && mine === generation.current) setState({ status: "failed", error: String((error as Error)?.message ?? error) });
		}
	}, [projectId, taskId]);

	useEffect(() => {
		latestMode.current = null;
		active.current = null;
		retired.current.clear();
		newest.current = 0;
		setState({ status: "loading" });
		setLive(null);
		setEnded(null);
		setTools({});
		setLiveStats(null);
		void reload();
		return () => { generation.current++; };
	}, [reload]);

	useEffect(() => {
		const onEvent = (e: Event) => {
			const event = (e as CustomEvent<HarnessConversationEvent>).detail;
			if (event.projectId !== projectId || event.taskId !== taskId) return;
			if (event.kind === "mode-changed") return applyMode(event.mode);
			if (event.kind === "turn-ended" && active.current && event.runId !== active.current) {
				// A previous run's final tool results can arrive after its successor starts.
				// Move open tool tabs to the stored rows without ending the new run.
				retire(event.runId);
				void reload(true);
				return;
			}
			// Closed while no turn ran, here or in another window: what waits and the transcript's record change.
			if (event.kind === "question-closed") {
				void reload();
				return;
			}
			// Answered while a turn ran beside the question: the card shows the answer waiting for that turn's end.
			if (event.kind === "answer-queued") {
				setState((current) => current.status === "ready" && current.conversation.question?.toolCallId === event.toolCallId
					? { ...current, conversation: { ...current.conversation, queuedAnswer: { toolCallId: event.toolCallId, text: event.answer } } }
					: current);
				return;
			}
			// The question closed before the answer could go: the view says so; the card and the record change.
			if (event.kind === "answer-dropped") {
				void reload();
				return;
			}
			if (event.kind !== "queued" && event.kind !== "restarted" && retired.current.has(event.runId)) return;
			if (event.kind === "turn-started") {
				const at = Date.parse(event.at);
				if (active.current === event.runId || at < newest.current) return;
				if (active.current) retire(active.current);
				active.current = event.runId;
				if (at) newest.current = at;
				setEnded(null);
				setLiveStats({ runId: event.runId, stats: null, receivedAt: performance.now() });
				setLive({ runId: event.runId, prompt: event.prompt, startedAt: event.at, ...(event.parts ? { parts: event.parts } : {}), ...(event.images ? { images: event.images } : {}), blocks: [], open: false, ...(event.compact ? { compact: true } : {}), ...(event.replaces ? { replaces: event.replaces } : {}), ...(event.question ? { question: event.question } : {}) });
				return;
			}
			if (event.kind !== "queued" && event.kind !== "restarted" && active.current && event.runId !== active.current) return;
			if (event.kind === "turn-ended") {
				retire(event.runId);
				active.current = null;
				setEnded({ runId: event.runId, outcome: event.outcome, error: event.error, ...(event.extension ? { extension: event.extension } : {}), ...(event.notRun ? { notRun: true } : {}) });
				// The stored transcript replaces the streamed text once it is read back.
				void reload();
				return;
			}
			if (event.kind === "turn-stats") {
				setLiveStats({ runId: event.runId, stats: event.stats, receivedAt: performance.now() });
				return;
			}
			if (event.kind === "restarted") {
				if (active.current) retire(active.current);
				active.current = null;
				setLiveStats(null);
				setLive(null);
				setEnded(null);
				setTools({});
				void reload();
				return;
			}
			if (event.kind === "approval") {
				const approval = event.approval;
				setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, approval } } : current));
				return;
			}
			if (event.kind === "queued") {
				const { count: queued, queue } = event;
				setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, queued, queue } } : current));
				return;
			}
			if (event.kind === "steer-delivered") {
				const steer = { id: event.steerId, prompt: event.prompt, at: event.at, ...(event.parts ? { parts: event.parts } : {}), ...(event.images ? { images: event.images } : {}) };
				setLive((current) => (current && current.runId === event.runId ? addSteer(current, steer) : current));
				return;
			}
			// A tool the view first met in the transcript (opened while it ran) is updated through the overlay too.
			if (event.kind === "tool-progress" || event.kind === "tool-ended") {
				const update: HarnessToolLive = event.kind === "tool-progress" ? { tail: event.tail } : { result: event.result };
				setTools((current) => ({ ...current, [event.toolCallId]: { ...current[event.toolCallId], ...update } }));
				return;
			}
			// A subagent's events (H9) feed its card through `subagent-live.ts`, not this turn's blocks.
			if (event.kind !== "assistant-delta" && event.kind !== "thinking-delta" && event.kind !== "thinking-done" && event.kind !== "assistant-done" && event.kind !== "tool-started") return;
			setLive((current) => {
				if (!current || current.runId !== event.runId) return current;
				if (event.kind === "assistant-delta") return appendDelta(current, "text", event.delta);
				if (event.kind === "thinking-delta") return appendDelta(current, "thinking", event.delta);
				if (event.kind === "thinking-done") return endThinking(current, event.durationMs);
				if (event.kind === "assistant-done") return { ...current, open: false };
				if (current.blocks.some((block) => block.kind === "tool" && block.id === event.toolCallId)) return current;
				return { ...current, blocks: [...current.blocks, { kind: "tool", id: event.toolCallId, name: event.name, args: event.args }], open: false };
			});
		};
		window.addEventListener(HARNESS_EVENT, onEvent);
		return () => window.removeEventListener(HARNESS_EVENT, onEvent);
	}, [projectId, taskId, reload, applyMode]);

	// The dock tab and the Show rail count what waits on the user while no Session panel is on screen.
	useEffect(() => {
		if (state.status === "ready") publishDecisionCount(taskId, pendingDecisions(state.conversation));
	}, [state, taskId]);

	const setMode = useCallback(async (mode: Dev3Mode) => {
		const revision = latestMode.current;
		const saved = await api.request.setHarnessMode({ projectId, taskId, mode });
		if (saved.mode && revision === latestMode.current) applyMode(saved.mode);
	}, [projectId, taskId, applyMode]);

	const setModel = useCallback(
		async (model: HarnessModelRef | null) => {
			const composer = await api.request.setHarnessModel({ projectId, taskId, model });
			setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, composer: { ...composer, mode: current.conversation.composer.mode } } } : current));
		},
		[projectId, taskId],
	);

	const setThinkingLevel = useCallback(
		async (level: HarnessThinkingLevel | null) => {
			const composer = await api.request.setHarnessThinkingLevel({ projectId, taskId, level });
			setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, composer: { ...composer, mode: current.conversation.composer.mode } } } : current));
		},
		[projectId, taskId],
	);

	const setAccount = useCallback(
		async (accountId: string, model: HarnessModelRef | null, level: HarnessThinkingLevel | null) => {
			const composer = await api.request.setHarnessAccount({ projectId, taskId, accountId, model, level });
			setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, composer } } : current));
		},
		[projectId, taskId],
	);

	return { state, live, tools, ended, liveStats, reload, setMode, setModel, setThinkingLevel, setAccount };
}
