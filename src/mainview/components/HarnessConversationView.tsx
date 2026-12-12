import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";
import HarnessComposer from "../harness/HarnessComposer";
import { type HarnessTurnEnd, useHarnessConversation } from "../harness/useHarnessConversation";
import { useT } from "../i18n";
import type { Route } from "../state";
import { HarnessReplyMarkdown } from "./pr-review/markdown";

/** Within this distance of the bottom the view follows new text; further up it leaves the reader alone. */
const STICK_PX = 48;

interface HarnessConversationViewProps {
	projectId: string;
	taskId: string;
	navigate: (route: Route) => void;
}

// Memoized, as is AgentReply: a streamed delta re-renders the view, and only the live reply has changed.
const UserBubble = memo(function UserBubble({ text }: { text: string }) {
	const t = useT();
	return (
		<article className="flex justify-end" data-testid="harness-user-message">
			<h3 className="sr-only">{t("harness.you")}</h3>
			<p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-raised px-3.5 py-2 text-sm text-fg">{text}</p>
		</article>
	);
});

interface AgentReplyProps {
	text: string;
	projectId: string;
	taskId: string;
	streaming?: boolean;
	error?: string;
	stopped?: boolean;
}

const AgentReply = memo(function AgentReply({ text, projectId, taskId, streaming = false, error, stopped = false }: AgentReplyProps) {
	const t = useT();
	return (
		<article className="min-w-0" data-testid="harness-agent-message">
			<h3 className="sr-only">{t("harness.agent")}</h3>
			{text && <HarnessReplyMarkdown body={text} projectId={projectId} taskId={taskId} streaming={streaming} />}
			{error && <p className="mt-1 text-xs text-danger">{t("harness.replyFailed", { error })}</p>}
			{stopped && <p className="mt-1 text-xs text-fg-muted">{t("harness.turnStopped")}</p>}
		</article>
	);
});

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
	const { state, live, ended, reload, setChoice } = useHarnessConversation(projectId, taskId);
	const scrollRef = useRef<HTMLDivElement>(null);
	const [stuck, setStuck] = useState(true);
	const [announcement, setAnnouncement] = useState("");

	const messages = state.status === "ready" ? state.conversation.messages : [];
	const liveText = live?.replies.join("") ?? "";

	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (el && stuck) el.scrollTop = el.scrollHeight;
	}, [messages.length, liveText, live?.prompt, ended, stuck]);

	useEffect(() => {
		if (!ended) return;
		setAnnouncement(ended.outcome === "settled" ? t("harness.replyFinished") : ended.outcome === "aborted" ? t("harness.turnStopped") : t("harness.turnFailed", { error: ended.error ?? ended.outcome }));
	}, [ended, t]);

	const onScroll = () => {
		const el = scrollRef.current;
		if (el) setStuck(el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX);
	};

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

	const { composer, runningRunId } = state.conversation;
	const running = runningRunId ?? live?.runId ?? null;
	const waiting = live !== null && live.replies.every((reply) => !reply);
	const empty = messages.length === 0 && !live;
	const model = composer.choice?.model ? `${composer.choice.model.provider}/${composer.choice.model.id}` : t("harness.modelDefault");
	const account = composer.accounts.find((a) => a.id === composer.choice?.accountId)?.label;

	return (
		<section data-testid="harness-conversation-view" aria-label={t("harness.conversationLabel")} className="relative flex h-full w-full min-h-0 flex-col bg-base">
			<div className="relative min-h-0 flex-1">
				<div ref={scrollRef} onScroll={onScroll} className="absolute inset-0 overflow-y-auto" data-testid="harness-transcript">
					{empty ? (
						<div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
							<h2 className="text-sm font-medium text-fg-2 text-balance">{t("harness.emptyTitle")}</h2>
							{account && <p className="max-w-sm text-xs text-fg-muted text-pretty">{t("harness.emptyBody", { model, account })}</p>}
						</div>
					) : (
						<div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5">
							{state.conversation.truncated && (
								<p className="text-center text-xs text-fg-muted" data-testid="harness-older-hidden">
									{t("harness.olderHidden")}
								</p>
							)}
							{messages.map((message, index) =>
								message.role === "user" ? (
									<UserBubble key={messageKey(message, index)} text={message.text} />
								) : (
									<AgentReply
										key={messageKey(message, index)}
										text={message.text}
										error={message.error}
										stopped={message.stopped}
										projectId={projectId}
										taskId={taskId}
									/>
								),
							)}
							{live?.prompt && <UserBubble text={live.prompt} />}
							{live?.replies
								.filter((reply) => reply)
								.map((reply, index, all) => (
									<AgentReply key={`live-${index}`} text={reply} projectId={projectId} taskId={taskId} streaming={index === all.length - 1} />
								))}
							{waiting && (
								<p className="text-xs text-fg-muted motion-safe:animate-pulse" data-testid="harness-working">
									{t("harness.working")}
								</p>
							)}
							{!live && ended && !(ended.outcome === "aborted" && messages[messages.length - 1]?.stopped) && <TurnEndLine end={ended} />}
						</div>
					)}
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
			<p className="sr-only" aria-live="polite">
				{announcement}
			</p>
			<HarnessComposer projectId={projectId} taskId={taskId} composer={composer} runningRunId={running} onChoice={setChoice} navigate={navigate} />
		</section>
	);
}

export default HarnessConversationView;
