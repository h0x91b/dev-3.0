import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HarnessBlock, HarnessToolResult, HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { type OpenTools, OpenToolsContext, ThinkingCard, ToolCard, type ToolState } from "../harness/HarnessBlocks";
import HarnessComposer from "../harness/HarnessComposer";
import { type HarnessLiveBlock, type HarnessLiveTurn, type HarnessToolLive, type HarnessTurnEnd, useHarnessConversation } from "../harness/useHarnessConversation";
import { type TranslationKey, useT } from "../i18n";
import { type PromptSegment, promptSegments } from "../../shared/agent-envelope-segments";
import { AgentTrafficIcon } from "./HeaderIcons";
import type { Route } from "../state";
import { HarnessReplyMarkdown } from "./pr-review/markdown";

/** Within this distance of the bottom the view follows new text; further up it leaves the reader alone. */
const STICK_PX = 48;

interface HarnessConversationViewProps {
	projectId: string;
	taskId: string;
	navigate: (route: Route) => void;
}

const ROLE_LABEL_KEYS: Record<string, TranslationKey> = {
	coordinator: "createTask.taskTypeCoordinator",
	"pr-review": "createTask.taskTypeReview",
	"board-cleanup": "createTask.taskTypeCleanup",
};

/** `<seq:12>` reads as `#12`; a raw task id as its short form. */
function senderName(segment: Extract<PromptSegment, { kind: "agent-message" }>): string {
	if (segment.fromSender) return segment.fromSender;
	const seq = /^<seq:(.+)>$/.exec(segment.fromTask ?? "");
	if (seq) return `#${seq[1]}`;
	return (segment.fromTask ?? "").slice(0, 8);
}

function TrafficCard({ segment }: { segment: Extract<PromptSegment, { kind: "agent-message" }> }) {
	const t = useT();
	const roleKey = segment.fromRole ? ROLE_LABEL_KEYS[segment.fromRole] : undefined;
	return (
		<article className="w-full max-w-[85%] self-end rounded-xl bg-agent/5 px-3.5 py-2.5 ring-1 ring-inset ring-agent/30" data-testid="harness-traffic-message">
			<h3 className="flex min-w-0 items-center gap-1.5 text-xs text-agent">
				<AgentTrafficIcon className="h-3.5 w-3.5 shrink-0" />
				<span className="shrink-0 font-semibold">{t("harness.trafficFrom", { sender: senderName(segment) })}</span>
				{segment.fromTitle && <span className="min-w-0 truncate text-fg-3">{segment.fromTitle}</span>}
				{segment.fromRole && (
					<span className="shrink-0 rounded-full bg-agent/15 px-1.5 text-micro font-medium">{roleKey ? t(roleKey) : segment.fromRole}</span>
				)}
			</h3>
			{segment.subject && <p className="mt-1 text-sm font-medium text-fg text-pretty">{segment.subject}</p>}
			<p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg-2">{segment.body}</p>
		</article>
	);
}

function PrStatusCard({ body }: { body: string }) {
	const t = useT();
	return (
		<article className="w-full max-w-[85%] self-end rounded-xl bg-raised px-3.5 py-2.5" data-testid="harness-pr-status-message">
			<h3 className="text-xs font-semibold text-fg-3">{t("harness.prStatus")}</h3>
			<p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg-2">{body}</p>
		</article>
	);
}

// Memoized, as are the agent's blocks: a streamed delta re-renders the view, and only the live block has changed.
const UserBubble = memo(function UserBubble({ text }: { text: string }) {
	const t = useT();
	// A message another agent sent (or a PR note) is shown as what it is, not as the user's words.
	const segments = useMemo(() => promptSegments(text), [text]);
	return (
		<div className="flex flex-col items-end gap-2">
			{segments.map((segment, index) =>
				segment.kind === "agent-message" ? (
					<TrafficCard key={index} segment={segment} />
				) : segment.kind === "pr-status" ? (
					<PrStatusCard key={index} body={segment.body} />
				) : (
					<article key={index} className="flex w-full justify-end" data-testid="harness-user-message">
						<h3 className="sr-only">{t("harness.you")}</h3>
						<p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-raised px-3.5 py-2 text-sm text-fg">{segment.text}</p>
					</article>
				),
			)}
		</div>
	);
});

interface TextBlockProps {
	text: string;
	projectId: string;
	taskId: string;
	streaming: boolean;
}

const TextBlock = memo(function TextBlock({ text, projectId, taskId, streaming }: TextBlockProps) {
	return <HarnessReplyMarkdown body={text} projectId={projectId} taskId={taskId} streaming={streaming} />;
});

function toolState(result: HarnessToolResult | undefined, running: boolean): ToolState {
	if (result) return result.isError ? "failed" : "done";
	return running ? "running" : "unfinished";
}

export interface AgentMessageProps {
	blocks: readonly (HarnessBlock | HarnessLiveBlock)[];
	tools: Record<string, HarnessToolLive>;
	projectId: string;
	taskId: string;
	/** A tool with no result yet is still running (part of the running turn), not cut short. */
	toolsRun: boolean;
	/** The last block is still arriving. */
	streaming?: boolean;
	error?: string;
	stopped?: boolean;
}

/** A progress push renews the whole overlay; a message re-renders only when one of its own tools changed (review 2571 n6). */
export function sameOwnTools(prev: AgentMessageProps, next: AgentMessageProps): boolean {
	const keys = new Set([...Object.keys(prev), ...Object.keys(next)] as (keyof AgentMessageProps)[]);
	for (const key of keys) if (key !== "tools" && prev[key] !== next[key]) return false;
	return next.blocks.every((block) => block.kind !== "tool" || prev.tools[block.id] === next.tools[block.id]);
}

const AgentMessage = memo(function AgentMessage({ blocks, tools, projectId, taskId, toolsRun, streaming = false, error, stopped = false }: AgentMessageProps) {
	const t = useT();
	return (
		<article className="flex min-w-0 flex-col gap-2" data-testid="harness-agent-message">
			<h3 className="sr-only">{t("harness.agent")}</h3>
			{blocks.map((block, index) => {
				const open = streaming && index === blocks.length - 1;
				if (block.kind === "text") return block.text ? <TextBlock key={index} text={block.text} projectId={projectId} taskId={taskId} streaming={open} /> : null;
				if (block.kind === "thinking") return <ThinkingCard key={index} text={block.text} redacted={block.redacted} shortened={"shortened" in block && block.shortened} streaming={open} />;
				const live = tools[block.id];
				const result = ("result" in block ? block.result : undefined) ?? live?.result;
				return (
					<ToolCard
						key={block.id}
						id={block.id}
						name={block.name}
						args={block.args}
						result={result}
						tail={live?.tail}
						state={toolState(result, toolsRun)}
						shortened={"shortened" in block && block.shortened}
						projectId={projectId}
						taskId={taskId}
					/>
				);
			})}
			{error && <p className="text-xs text-danger">{t("harness.replyFailed", { error })}</p>}
			{stopped && <p className="text-xs text-fg-muted">{t("harness.turnStopped")}</p>}
		</article>
	);
}, sameOwnTools);


/** What the running turn is doing now, when its own text does not show it. */
function activityOf(live: HarnessLiveTurn, tools: Record<string, HarnessToolLive>, runningStoredTool: string | null): "working" | "thinking" | { tool: string } | null {
	const last = live.blocks[live.blocks.length - 1];
	if (!last) return runningStoredTool ? { tool: runningStoredTool } : "working";
	if (last.kind === "tool") return tools[last.id]?.result ? "working" : { tool: last.name };
	if (!live.open) return "working";
	return last.kind === "thinking" ? "thinking" : null;
}

function TurnEndLine({ end }: { end: HarnessTurnEnd }) {
	const t = useT();
	if (end.outcome === "settled") return null;
	const error = end.error ?? end.outcome;
	const text =
		end.outcome === "aborted" ? t("harness.turnStopped") : end.outcome === "refused" ? t("harness.turnRefused", { error }) : t("harness.turnFailed", { error });
	return (
		<p className={`text-xs ${end.outcome === "aborted" ? "text-fg-muted" : "text-danger"}`} data-testid="harness-turn-end">
			{text}
		</p>
	);
}

function messageKey(message: HarnessTranscriptMessage, index: number): string {
	return `${message.id}:${index}`;
}

/** A harness task's conversation, where other tasks have a terminal (design D4, bible §5). */
function HarnessConversationView({ projectId, taskId, navigate }: HarnessConversationViewProps) {
	const t = useT();
	const { state, live, tools, ended, reload, setChoice } = useHarnessConversation(projectId, taskId);
	const scrollRef = useRef<HTMLDivElement>(null);
	const [stuck, setStuck] = useState(true);
	const stuckRef = useRef(true);
	stuckRef.current = stuck;
	const lastScrollTop = useRef(0);
	const [announcement, setAnnouncement] = useState("");

	const messages = useMemo(() => (state.status === "ready" ? state.conversation.messages : []), [state]);
	// pi stores a message with its tool calls at its end, before the first starts: a view that opened in between
	// already shows those calls from the transcript, so their live starts add nothing (review 2571 W1).
	const storedToolIds = useMemo(
		() => new Set(messages.flatMap((message) => (message.role === "assistant" ? message.blocks.flatMap((block) => (block.kind === "tool" ? [block.id] : [])) : []))),
		[messages],
	);
	const liveTurn = useMemo(
		() => live && { ...live, blocks: live.blocks.filter((block) => block.kind !== "tool" || !storedToolIds.has(block.id)) },
		[live, storedToolIds],
	);
	const [openTools, setOpenTools] = useState<ReadonlySet<string>>(() => new Set());
	const openToolsValue = useMemo<OpenTools>(
		() => ({
			open: openTools,
			toggle: (id) =>
				setOpenTools((current) => {
					const next = new Set(current);
					if (!next.delete(id)) next.add(id);
					return next;
				}),
		}),
		[openTools],
	);
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (el && stuck) el.scrollTop = el.scrollHeight;
	}, [messages.length, live, tools, ended, stuck]);

	useEffect(() => {
		if (!ended) return;
		setAnnouncement(ended.outcome === "settled" ? t("harness.replyFinished") : ended.outcome === "aborted" ? t("harness.turnStopped") : t("harness.turnFailed", { error: ended.error ?? ended.outcome }));
	}, [ended, t]);

	// Content that grows after a render (Markdown finishing a block, an image loading) never scrolls up: only
	// the reader moving up lets go of the bottom, and reaching it again holds on.
	const onScroll = () => {
		const el = scrollRef.current;
		if (!el) return;
		if (el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX) setStuck(true);
		else if (el.scrollTop < lastScrollTop.current) setStuck(false);
		lastScrollTop.current = el.scrollTop;
	};

	const observer = useRef<ResizeObserver | null>(null);
	const followContent = useCallback((content: HTMLDivElement | null) => {
		observer.current?.disconnect();
		observer.current = null;
		if (!content) return;
		observer.current = new ResizeObserver(() => {
			const el = scrollRef.current;
			if (el && stuckRef.current) el.scrollTop = el.scrollHeight;
		});
		observer.current.observe(content);
	}, []);

	const jumpToLatest = () => {
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
		setStuck(true);
	};

	if (state.status === "loading") {
		return (
			<section data-testid="harness-conversation-view" className="flex h-full w-full items-center justify-center bg-base text-xs text-fg-muted" aria-busy="true">
				{t("harness.loading")}
			</section>
		);
	}
	if (state.status === "failed") {
		return (
			<section data-testid="harness-conversation-view" className="flex h-full w-full flex-col items-center justify-center gap-2 bg-base px-6 text-center">
				<p role="alert" className="max-w-sm text-sm text-danger text-pretty">
					{t("harness.loadFailed", { error: state.error })}
				</p>
				<button type="button" onClick={() => void reload()} className="rounded-lg bg-raised px-3 py-1.5 text-sm text-fg shadow-[0_0_0_1px_rgb(var(--border-default))] hover:bg-raised-hover">
					{t("harness.retry")}
				</button>
			</section>
		);
	}

	const { composer, runningRunId, interrupted, newerVersion, queued } = state.conversation;
	const running = runningRunId ?? live?.runId ?? null;
	// Opened onto a running turn: its earlier messages are stored, and a tool after its prompt may still run.
	const lastPrompt = messages.map((message) => message.role).lastIndexOf("user");
	const storedToolsRun = running !== null && live !== null && !live.prompt;
	const openStoredTools = storedToolsRun
		? messages
				.slice(lastPrompt + 1)
				.flatMap((message) => (message.role === "assistant" ? message.blocks : []))
				.filter((block) => block.kind === "tool" && !block.result && !tools[block.id]?.result)
		: [];
	const lastOpen = openStoredTools[openStoredTools.length - 1];
	const runningStoredTool = lastOpen?.kind === "tool" ? lastOpen.name : null;
	const activity = liveTurn ? activityOf(liveTurn, tools, runningStoredTool) : null;
	const lastMessage = messages[messages.length - 1];
	const empty = messages.length === 0 && !live;
	const model = composer.choice?.model ? `${composer.choice.model.provider}/${composer.choice.model.id}` : t("harness.modelDefault");
	const account = composer.accounts.find((a) => a.id === composer.choice?.accountId)?.label;

	return (
		<section data-testid="harness-conversation-view" aria-label={t("harness.conversationLabel")} className="relative flex h-full w-full min-h-0 flex-col bg-base">
			<div className="relative min-h-0 flex-1">
				<div ref={scrollRef} onScroll={onScroll} className="absolute inset-0 overflow-y-auto" data-testid="harness-transcript">
					<OpenToolsContext.Provider value={openToolsValue}>
					{empty ? (
						<div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
							<h2 className="text-sm font-medium text-fg-2 text-balance">{t("harness.emptyTitle")}</h2>
							{account && <p className="max-w-sm text-xs text-fg-muted text-pretty">{t("harness.emptyBody", { model, account })}</p>}
						</div>
					) : (
						<div ref={followContent} className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5">
							{state.conversation.truncated && (
								<p className="text-center text-xs text-fg-muted" data-testid="harness-older-hidden">
									{t("harness.olderHidden")}
								</p>
							)}
							{messages.map((message, index) =>
								message.role === "user" ? (
									<UserBubble key={messageKey(message, index)} text={message.text} />
								) : (
									<AgentMessage
										key={messageKey(message, index)}
										blocks={message.blocks}
										tools={tools}
										toolsRun={storedToolsRun && index > lastPrompt}
										error={message.error}
										stopped={message.stopped}
										projectId={projectId}
										taskId={taskId}
									/>
								),
							)}
							{live?.prompt && <UserBubble text={live.prompt} />}
							{liveTurn && liveTurn.blocks.length > 0 && (
								<AgentMessage blocks={liveTurn.blocks} tools={tools} toolsRun projectId={projectId} taskId={taskId} streaming={liveTurn.open} />
							)}
							{activity && (
								<p className="text-xs text-fg-muted motion-safe:animate-pulse" data-testid="harness-working">
									{activity === "working" ? t("harness.working") : activity === "thinking" ? t("harness.activityThinking") : t("harness.activityTool", { tool: activity.tool })}
								</p>
							)}
							{interrupted && !live && !ended && (
								<p className="text-xs text-fg-muted text-pretty" data-testid="harness-interrupted">
									{t("harness.interrupted")}
								</p>
							)}
							{!live && ended && !(ended.outcome === "aborted" && lastMessage?.role === "assistant" && lastMessage.stopped) && <TurnEndLine end={ended} />}
						</div>
					)}
					</OpenToolsContext.Provider>
				</div>
				{!stuck && !empty && (
					<button
						type="button"
						onClick={jumpToLatest}
						className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-elevated px-3 py-1 text-xs text-fg-2 shadow-[0_0_0_1px_rgb(var(--border-default)),0_4px_12px_rgb(0_0_0/0.25)] hover:bg-elevated-hover"
						data-testid="harness-jump-latest"
					>
						{t("harness.jumpToLatest")}
					</button>
				)}
			</div>
			{queued > 0 && (
				<p className="mx-auto w-full max-w-3xl px-4 pt-2 text-xs text-fg-muted tabular-nums" data-testid="harness-queued">
					{t.plural("harness.queued", queued)}
				</p>
			)}
			<p className="sr-only" aria-live="polite">
				{announcement}
			</p>
			<HarnessComposer projectId={projectId} taskId={taskId} composer={composer} runningRunId={running} newerVersion={newerVersion} onChoice={setChoice} navigate={navigate} />
		</section>
	);
}

export default HarnessConversationView;
