import { coordinatorQuestions } from "../../shared/coordinator-questions";
import type { Dev3Mode } from "../../shared/dev3-agent";
import type { HarnessContextBudgets } from "../../shared/harness-context-budget";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
	HarnessBlock,
	HarnessComposerState,
	HarnessContextBudgetChange,
	HarnessModelRef,
	HarnessThinkingLevel,
	HarnessConversation,
	HarnessConversationEvent,
	HarnessToolResult,
	HarnessTurnStats,
	HarnessUserPart,
	HarnessTranscriptMessage,
} from "../../shared/harness-conversation";
import { MAX_RUN_STARTS } from "../../shared/harness-conversation";
import type { GlobalSettings } from "../../shared/types";
import type { HarnessProviderFailure } from "../../shared/harness-provider-failure";
import { TAIL_MESSAGES } from "../../shared/harness-history";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { api } from "../rpc";
import { dropDiscussionPreviews, endDiscussionPreviews, followDiscussionPreviews, readDiscussionPreviews, writeDiscussionPreview } from "./discussion-preview-store";
import { forUser, pendingDecisions, publishDecisionCount } from "./decision-count";
import { useTaskApprovals } from "./task-approvals";
import { useWaitingCards } from "./waiting-cards";
import { subscribeReads } from "./discussion-store";
import { coordinatorQuestionsNow, useCoordinatorQuestions } from "./topic-store";
import { unreadAnswers, waitingTopicCount } from "./topics";

/** A streamed block: a tool's output and result live in the tools overlay, keyed by its call id. */
export type HarnessLiveBlock = Exclude<HarnessBlock, { kind: "tool" }> | Omit<Extract<HarnessBlock, { kind: "tool" }>, "result">;

/** The turn this view is watching: the prompt it sent and the blocks streamed so far, in pi's order. */
export interface HarnessLiveTurn {
	runId: string;
	/** Empty when the view opened onto a turn whose prompt is in the transcript already. */
	prompt: string;
	/** The host's split of a turn it delivered from the inbox: who sent each piece. */
	parts?: HarnessUserPart[];
	/** How many images its prompt carries (A1). */
	images?: number;
	blocks: HarnessLiveBlock[];
	/** Messages it had finished when `blocks` began, and where in `blocks` each one finished since ended. */
	base?: number;
	ends?: number[];
	/** The stored id of each message in `ends`, once the host named it. */
	entryIds?: (string | undefined)[];
	/** The last text or thinking block is still arriving; a delta of its kind continues it. */
	open: boolean;
	/** When the host started it (`turn-started.at`); absent when the view opened onto it with its prompt stored (the ledger says then). */
	startedAt?: string;
	/** A `/compact` turn: it summarizes the conversation, it answers no message. */
	compact?: boolean;
	/** The user's edit: the stored message it replaces, hidden with everything after it while the turn runs. */
	replaces?: string;
	/** Messages the user steered into it that pi took in, each after the blocks streamed before it. */
	steers?: HarnessLiveSteer[];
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

/** The run's `ended`-th finished message is stored as `entryId`. One this view read back as stored already needs no id here. */
export function nameStored(turn: HarnessLiveTurn, entryId: string, ended: number): HarnessLiveTurn {
	const at = ended - (turn.base ?? 0) - 1;
	if (at < 0 || at >= (turn.ends?.length ?? 0) || turn.entryIds?.[at] === entryId) return turn;
	const entryIds = [...(turn.entryIds ?? [])];
	entryIds[at] = entryId;
	return { ...turn, entryIds };
}

/** For each streamed block, the stored message it is part of; undefined while its message is not stored. */
export function blockEntryIds({ blocks, ends = [], entryIds = [] }: Pick<HarnessLiveTurn, "blocks" | "ends" | "entryIds">): (string | undefined)[] {
	let message = 0;
	return blocks.map((_, index) => {
		while (message < ends.length && ends[message] <= index) message++;
		return message < ends.length ? entryIds[message] : undefined;
	});
}

/** What the pushes said about one tool call: its running output, then its result. */
export interface HarnessToolLive {
	/** When this view saw it start (`performance.now()`). */
	startedAt?: number;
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
	failure?: HarnessProviderFailure;
	/** The prompt never reached the model: the message the user sent was not sent. */
	notRun?: boolean;
	/** dev3 goes on with it by itself later. */
	retrying?: true;
}

export type HarnessConversationState =
	| { status: "loading" }
	| { status: "failed"; error: string }
	| { status: "ready"; conversation: HarnessConversation };

export const HARNESS_EVENT = "rpc:harnessConversationEvent";
export const CONTEXT_BUDGET_EVENT = "rpc:harnessContextBudgetChanged";

/** The turn running now: the host's record, or one pushed since the conversation was read. */
export function runningRunIdOf(conversation: Pick<HarnessConversation, "runningRunId">, live: HarnessLiveTurn | null): string | null {
	return live?.runId ?? conversation.runningRunId;
}

/** A running turn's finished messages this view streams before it reads them back as stored ones. */
export const REBASE_AFTER_MESSAGES = 12;

/** How soon a view that shows a send still starting asks what became of it. */
export const STARTING_REREAD_MS = 1_000;

/** How a chat view reads the conversation: only its newest messages, from the one its window starts at. */
export interface TailRead {
	from: () => string | undefined;
}

/**
 * The live turn less the messages a read of the conversation already holds as stored ones. The host counts a turn's
 * finished messages as it announces them, so its count says which of the streamed blocks those are.
 */
export function rebaseLive(turn: HarnessLiveTurn, { messages, runningEnded = 0 }: Pick<HarnessConversation, "messages" | "runningEnded">): HarnessLiveTurn {
	const { ends = [], entryIds, base = 0, startedAt, steers } = turn;
	const stored = Math.max(0, Math.min(runningEnded - base, ends.length));
	// Its prompt is stored before its first message: it can be there with none finished yet.
	const prompted = stored > 0 || (startedAt !== undefined && messages.some((message) => message.role === "user" && !message.steered && message.at >= startedAt));
	if (!prompted) return turn;
	const cut = stored > 0 ? ends[stored - 1] : 0;
	const has = (prompt: string, at: string) => messages.some((message) => message.role === "user" && message.at >= at && message.text === prompt);
	const left = steers?.filter((steer) => steer.after > cut || (steer.after === cut && !has(steer.prompt, startedAt ?? ""))).map((steer) => ({ ...steer, after: steer.after - cut }));
	const { parts: _parts, images: _images, steers: _steers, replaces: _replaces, ...kept } = turn;
	return { ...kept, prompt: "", blocks: turn.blocks.slice(cut), ends: ends.slice(stored).map((end) => end - cut), ...(entryIds ? { entryIds: entryIds.slice(stored) } : {}), base: base + stored, ...(left?.length ? { steers: left } : {}) };
}

/** The tool overlay less the calls whose results are stored. */
function unstoredTools(tools: Record<string, HarnessToolLive>, messages: readonly HarnessTranscriptMessage[]): Record<string, HarnessToolLive> {
	const stored = new Set(messages.flatMap((message) => (message.role === "assistant" ? message.blocks : [])).flatMap((block) => (block.kind === "tool" && block.result ? [block.id] : [])));
	return Object.fromEntries(Object.entries(tools).filter(([id]) => !stored.has(id)));
}

const CHOICE_EVENT = "dev3:harnessChoiceSaved";

interface SavedChoice {
	projectId: string;
	taskId: string;
	composer: HarnessComposerState;
	/** Another account: its permissions come with it. */
	account?: true;
}

/** A saved model, effort or account reaches every view of the chat in this window: the panels measure on it too. */
const shareChoice = (detail: SavedChoice) => void window.dispatchEvent(new CustomEvent(CHOICE_EVENT, { detail }));

const withBudgets = (composer: HarnessComposerState, change: Partial<HarnessContextBudgets>): HarnessComposerState =>
	composer.contextBudgets ? { ...composer, contextBudgets: { ...composer.contextBudgets, ...change } } : composer;

export function useHarnessConversation(projectId: string, taskId: string, tail?: TailRead) {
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
	// So can a change of token limits: the shared set from any chat, this chat's own only from here.
	const latestBudgets = useRef<Partial<HarnessContextBudgets> | null>(null);
	const applyBudgets = useCallback((change: Partial<HarnessContextBudgets>) => {
		latestBudgets.current = { ...latestBudgets.current, ...change };
		setState((current) => (current.status === "ready" ? { ...current, conversation: { ...current.conversation, composer: withBudgets(current.conversation.composer, change) } } : current));
	}, []);
	const historyGeneration = useRef(0);
	const active = useRef<string | null>(null);
	const retired = useRef(new Set<string>());
	const newest = useRef(0);
	/** The run that goes on for a dead one, until it says something. */
	const resumed = useRef<string | null>(null);
	const retire = (runId: string) => {
		const ids = retired.current;
		ids.add(runId);
		if (ids.size > MAX_RUN_STARTS) ids.delete(ids.values().next().value!);
	};

	const tailRead = useRef(tail);
	tailRead.current = tail;
	/** Messages the running turn finished since the last read. */
	const finished = useRef(0);
	/** The composer as the last pick here saved it. */
	const latestChoice = useRef<HarnessComposerState | null>(null);
	/** Full reads under way. */
	const reading = useRef(0);
	/** `missed`: pushes may have been lost, so what streamed here is replaced by the host's account of it. */
	const reload = useCallback(async (historyOnly = false, missed = false) => {
		const mine = historyOnly ? generation.current : ++generation.current;
		const history = ++historyGeneration.current;
		const previousRun = active.current;
		const revision = latestMode.current;
		if (!historyOnly) reading.current++;
		const budgetRevision = latestBudgets.current;
		const choiceRevision = latestChoice.current;
		try {
			let conversation = await api.request.getHarnessConversation({ projectId, taskId, ...(tailRead.current ? { limit: TAIL_MESSAGES, from: tailRead.current.from() } : {}) });
			if (mine !== generation.current) return;
			if (historyOnly) {
				if (history !== historyGeneration.current || previousRun !== active.current || conversation.runningRunId !== previousRun) return;
				const { messages, truncated, runStarts, runStats, runTopics, sessionId, earlierPrompts } = conversation;
				setState((current) => current.status === "ready"
					? { ...current, conversation: { ...current.conversation, sessionId, messages, truncated, earlierPrompts, runStarts, runStats, runTopics } }
					: current);
				return;
			}
			if (latestMode.current && latestMode.current !== revision) {
				conversation = { ...conversation, composer: { ...conversation.composer, mode: latestMode.current.mode } };
			}
			if (latestBudgets.current && latestBudgets.current !== budgetRevision) {
				conversation = { ...conversation, composer: withBudgets(conversation.composer, latestBudgets.current) };
			}
			// A pick saved while this was read is the newer one.
			if (latestChoice.current && latestChoice.current !== choiceRevision) {
				const { account, choice, payment } = latestChoice.current;
				conversation = { ...conversation, composer: { ...conversation.composer, account, choice, payment } };
			}
			// A retry can start while the initial read is pending. Keep the transcript
			// from that read without replacing the new run, its stats or its deltas.
			const superseded = active.current && active.current !== previousRun && active.current !== conversation.runningRunId;
			if (!superseded) active.current = conversation.runningRunId;
			else if (conversation.runningRunId) retire(conversation.runningRunId);
			// The host's word wins, and a run it is about to resume keeps its id: neither has ended.
			if (active.current) retired.current.delete(active.current);
			for (const [id, at] of Object.entries(conversation.runStarts ?? {})) {
				if (id !== active.current && id !== conversation.resumingRunId) retire(id);
				newest.current = Math.max(newest.current, Date.parse(at) || 0);
			}
			if (conversation.recovery && conversation.recovery.runId !== active.current) retire(conversation.recovery.runId);
			if (superseded) {
				setState({ status: "ready", conversation: { ...conversation, runningRunId: null, runningMessage: null, recovery: undefined, interrupted: false } });
				return;
			}
			setState({ status: "ready", conversation });
			readDiscussionPreviews(projectId, taskId, conversation.runningRunId, conversation.runningDiscussionPreviews, missed);
			setLive((current) => {
				const { runningRunId, runningMessage, runningCompact, runningPrompt } = conversation;
				// Opened mid-message: start from what was streamed so far; the pushes that follow continue it.
				if (runningRunId) return !missed && current?.runId === runningRunId ? (tailRead.current ? rebaseLive(current, conversation) : current) : {
					runId: runningRunId,
					prompt: runningPrompt?.text ?? "",
					...(runningPrompt ? { startedAt: runningPrompt.at, parts: runningPrompt.parts, images: runningPrompt.images, replaces: runningPrompt.replaces } : {}),
					blocks: runningMessage ?? [],
					open: true,
					base: conversation.runningEnded ?? 0,
					...(runningCompact ? { compact: true } : {}),
				};
				return null;
			});
			// Results are in the transcript now; only a running turn's tools still need the overlay, seeded with the
			// calls of its batch that ended before this read. A push already here is newer and wins.
			if (!conversation.runningRunId || missed) setTools(Object.fromEntries(Object.entries(conversation.runningToolResults ?? {}).map(([id, result]) => [id, { result }])));
			else if (conversation.runningToolResults || tailRead.current) {
				const ended = conversation.runningToolResults ?? {};
				setTools((current) => {
					const next = tailRead.current ? unstoredTools(current, conversation.messages) : { ...current };
					for (const [id, result] of Object.entries(ended)) next[id] = { ...next[id], result: next[id]?.result ?? result };
					return next;
				});
			}
			const { runningRunId, runningStats } = conversation;
			setLiveStats((current) =>
				!runningRunId ? null : !missed && current?.runId === runningRunId && current.stats ? current : { runId: runningRunId, stats: runningStats ?? null, receivedAt: performance.now() },
			);
		} catch (error) {
			if (!historyOnly && mine === generation.current) setState({ status: "failed", error: String((error as Error)?.message ?? error) });
		} finally {
			if (!historyOnly) reading.current--;
		}
	}, [projectId, taskId]);

	useEffect(() => {
		latestMode.current = null;
		latestBudgets.current = null;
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
	useEffect(() => followDiscussionPreviews(projectId, taskId), [projectId, taskId]);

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
			if (event.kind === "payment" || event.kind === "retry-wait") {
				void reload();
				return;
			}
			// Questions outlive the turn that asked them: whichever run this names, the list replaces what is shown.
			if (event.kind === "questions") {
				const { questions } = event;
				setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, questions } } : current));
				return;
			}
			// So do discussions: an answer may come after its turn ended here.
			if (event.kind === "discussions") {
				const { discussions, finishedTopics } = event;
				setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, discussions, finishedTopics } } : current));
				return;
			}
			if (event.kind === "away") {
				const { away } = event;
				setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, away } } : current));
				return;
			}
			// And subagents: they outlive the turn that started them.
			if (event.kind === "subagents") {
				const { subagents } = event;
				setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, subagents } } : current));
				return;
			}
			// So do background commands.
			if (event.kind === "commands") {
				const { commands } = event;
				setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, commands } } : current));
				return;
			}
			if (event.kind === "extension-faults") {
				const extensionFaults = event.faults;
				setState((current) => (current.status === "ready" ? { status: "ready", conversation: { ...current.conversation, extensionFaults } } : current));
				return;
			}
			// What one of them does feeds `subagent-live.ts`: it names the run that started it, which may be long over.
			if (event.kind.startsWith("subagent-")) return;
			if (event.kind !== "queued" && event.kind !== "restarted" && retired.current.has(event.runId)) return;
			if (event.kind === "turn-started") {
				const at = Date.parse(event.at);
				if (active.current === event.runId || at < newest.current) return;
				const follows = active.current;
				if (follows) retire(follows);
				active.current = event.runId;
				// It goes on for a run whose worker died: what that one streamed is only in the stored history now.
				resumed.current = follows && !event.prompt ? event.runId : null;
				if (resumed.current) void reload();
				if (at) newest.current = at;
				endDiscussionPreviews(projectId, taskId);
				setEnded(null);
				setLiveStats({ runId: event.runId, stats: null, receivedAt: performance.now() });
				setLive({ runId: event.runId, prompt: event.prompt, startedAt: event.at, ...(event.parts ? { parts: event.parts } : {}), ...(event.images ? { images: event.images } : {}), blocks: [], open: false, ...(event.compact ? { compact: true } : {}), ...(event.replaces ? { replaces: event.replaces } : {}) });
				return;
			}
			if (event.kind !== "queued" && event.kind !== "restarted" && active.current && event.runId !== active.current) return;
			// A run at work that this view never saw start: its start was missed, so the host is asked once.
			if (!active.current && event.runId && event.kind !== "turn-ended" && event.kind !== "queued" && event.kind !== "restarted") {
				if (!reading.current) void reload();
				return;
			}
			if (event.kind === "discussion-preview") return writeDiscussionPreview(projectId, taskId, event.runId, event);
			if (event.kind === "discussion-preview-dropped") return dropDiscussionPreviews(projectId, taskId, event.runId, event.toolCallIds);
			if (event.kind === "turn-ended") {
				retire(event.runId);
				active.current = null;
				endDiscussionPreviews(projectId, taskId);
				setEnded({ runId: event.runId, outcome: event.outcome, error: event.error, ...(event.failure ? { failure: event.failure } : {}), ...(event.notRun ? { notRun: true } : {}), ...(event.retrying ? { retrying: true } : {}) });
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
				endDiscussionPreviews(projectId, taskId);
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
			if (event.kind === "assistant-stored") {
				const { entryId, ended, runId } = event;
				setLive((current) => (current && current.runId === runId ? nameStored(current, entryId, ended) : current));
				return;
			}
			if (event.kind !== "assistant-delta" && event.kind !== "thinking-delta" && event.kind !== "thinking-done" && event.kind !== "assistant-done" && event.kind !== "tool-started") return;
			if (event.kind === "tool-started") setTools((current) => (current[event.toolCallId] ? current : { ...current, [event.toolCallId]: { startedAt: performance.now() } }));
			// Its first word comes after the note that dev3 asked it to go on, which only the history has.
			if (resumed.current === event.runId) {
				resumed.current = null;
				void reload();
			}
			if (event.kind === "assistant-done" && tailRead.current && ++finished.current >= REBASE_AFTER_MESSAGES) {
				finished.current = 0;
				void reload();
			}
			setLive((current) => {
				if (!current || current.runId !== event.runId) return current;
				if (event.kind === "assistant-delta") return appendDelta(current, "text", event.delta);
				if (event.kind === "thinking-delta") return appendDelta(current, "thinking", event.delta);
				if (event.kind === "thinking-done") return endThinking(current, event.durationMs);
				if (event.kind === "assistant-done") return { ...current, open: false, ends: [...(current.ends ?? []), current.blocks.length] };
				if (current.blocks.some((block) => block.kind === "tool" && block.id === event.toolCallId)) return current;
				return { ...current, blocks: [...current.blocks, { kind: "tool", id: event.toolCallId, name: event.name, args: event.args }], open: false };
			});
		};
		window.addEventListener(HARNESS_EVENT, onEvent);
		return () => window.removeEventListener(HARNESS_EVENT, onEvent);
	}, [projectId, taskId, reload, applyMode]);

	// Opened while a send was still starting: its start is pushed, but a refusal is not.
	const starting = state.status === "ready" && !live && !state.conversation.runningRunId && state.conversation.runningPrompt;
	useEffect(() => {
		if (!starting) return;
		const timer = setTimeout(() => void reload(), STARTING_REREAD_MS);
		return () => clearTimeout(timer);
	}, [starting, reload]);

	// Pushes sent while the connection was down never arrive: a turn may have started, gone on or ended meanwhile.
	useEffect(() => {
		const onStatus = (e: Event) => {
			if ((e as CustomEvent<{ state: string }>).detail?.state === "connected") void reload(false, true);
		};
		window.addEventListener(RPC_STATUS_EVENT, onStatus);
		return () => window.removeEventListener(RPC_STATUS_EVENT, onStatus);
	}, [reload]);

	// An account was added, signed in or out, or removed: the composer names them all.
	useEffect(() => {
		const onAccounts = () => void reload();
		window.addEventListener("rpc:harnessAccountsChanged", onAccounts);
		return () => window.removeEventListener("rpc:harnessAccountsChanged", onAccounts);
	}, [reload]);

	useEffect(() => {
		const onChange = (e: Event) => {
			const { taskId: changed, budgets } = (e as CustomEvent<HarnessContextBudgetChange>).detail;
			applyBudgets(changed === taskId ? budgets : { shared: budgets.shared });
		};
		window.addEventListener(CONTEXT_BUDGET_EVENT, onChange);
		return () => window.removeEventListener(CONTEXT_BUDGET_EVENT, onChange);
	}, [taskId, applyBudgets]);

	useEffect(() => {
		const onChoice = (e: Event) => {
			const { projectId: project, taskId: changed, composer, account } = (e as CustomEvent<SavedChoice>).detail;
			if (project !== projectId || changed !== taskId) return;
			latestChoice.current = composer;
			setState((current) => {
				if (current.status !== "ready") return current;
				const { mode, contextBudgets } = current.conversation.composer;
				return { status: "ready", conversation: { ...current.conversation, composer: { ...composer, contextBudgets, ...(account ? {} : { mode }) } } };
			});
		};
		window.addEventListener(CHOICE_EVENT, onChoice);
		return () => window.removeEventListener(CHOICE_EVENT, onChoice);
	}, [projectId, taskId]);

	// The host lists topics only while they are on: a change of that setting, once saved, reads the conversation again.
	const questionsRead = useRef(coordinatorQuestionsNow());
	useEffect(() => {
		const onSettings = (event: Event) => {
			const next = coordinatorQuestions((event as CustomEvent<GlobalSettings>).detail.coordinatorQuestions);
			// The conversation may have been read before this window knew the setting.
			if (next === questionsRead.current && next === coordinatorQuestionsNow()) return;
			questionsRead.current = next;
			void reload();
		};
		window.addEventListener("rpc:globalSettingsUpdated", onSettings);
		return () => window.removeEventListener("rpc:globalSettingsUpdated", onSettings);
	}, [reload]);

	const waitingCards = useWaitingCards(projectId, taskId).length + useTaskApprovals(projectId, taskId).length;
	// The window may learn the setting after the conversation was read: the topics count from then on.
	const questionsShow = useCoordinatorQuestions();
	// The dock tab and the Show rail count what waits on the user while no Session panel is on screen.
	useEffect(() => {
		if (state.status !== "ready") return;
		const { conversation } = state;
		const publish = () => publishDecisionCount(taskId, pendingDecisions(conversation) + waitingCards, forUser(conversation.questions.open).length, waitingTopicCount(conversation), unreadAnswers(taskId, conversation));
		publish();
		return subscribeReads(publish);
	}, [state, taskId, waitingCards, questionsShow]);

	const setMode = useCallback(async (mode: Dev3Mode) => {
		const revision = latestMode.current;
		const saved = await api.request.setHarnessMode({ projectId, taskId, mode });
		if (saved.mode && revision === latestMode.current) applyMode(saved.mode);
	}, [projectId, taskId, applyMode]);

	const setModel = useCallback(
		async (model: HarnessModelRef | null, bySettings = false) => shareChoice({ projectId, taskId, composer: await api.request.setHarnessModel({ projectId, taskId, model, ...(bySettings ? { bySettings } : {}) }) }),
		[projectId, taskId],
	);

	const setThinkingLevel = useCallback(
		async (level: HarnessThinkingLevel | null) => shareChoice({ projectId, taskId, composer: await api.request.setHarnessThinkingLevel({ projectId, taskId, level }) }),
		[projectId, taskId],
	);

	const setAccount = useCallback(
		async (accountId: string, model: HarnessModelRef | null, level: HarnessThinkingLevel | null) =>
			shareChoice({ projectId, taskId, composer: await api.request.setHarnessAccount({ projectId, taskId, accountId, model, level }), account: true }),
		[projectId, taskId],
	);

	const setContextBudget = useCallback(
		async (expected: HarnessContextBudgets, next: HarnessContextBudgets) => {
			const revision = latestBudgets.current;
			const { composer, changed } = await api.request.setHarnessContextBudget({ projectId, taskId, expected, next });
			// The host pushes every saved change: one that came meanwhile is at least as new as this answer.
			if (composer.contextBudgets && revision === latestBudgets.current) applyBudgets(composer.contextBudgets);
			return { changed };
		},
		[projectId, taskId, applyBudgets],
	);

	const setComposer = useCallback((composer: HarnessComposerState) => shareChoice({ projectId, taskId, composer }), [projectId, taskId]);

	return { state, live, tools, ended, liveStats, reload, setComposer, setMode, setModel, setThinkingLevel, setAccount, setContextBudget };
}
