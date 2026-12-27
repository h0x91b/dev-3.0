import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { answerWithoutNote, type HarnessSettledQuestion } from "../../shared/harness-conversation";
import { discussionWaits, type FinishedTopicsCursor, type HarnessDiscussion, type TopicTurn } from "../../shared/harness-discussions";
import { plainRefs } from "../../shared/task-refs";
import { comparePriority, getTaskTitle, type Task } from "../../shared/types";
import { discussionUnread, isThread } from "../harness/discussion-store";
import { TaskMediaContext, useTaskMedia } from "../harness/reply-media";
import { clockDated } from "../harness/StreamRow";
import { TOUCH_TARGET } from "../harness/touch-target";
import { OpenableTopics } from "../harness/RecordedAnswerNote";
import { setTopicsOnScreen, subscribeTopics, takeWantedTopic, type TopicFilter, topicVersion, topicView, useCoordinatorQuestions, wantedTopic } from "../harness/topic-store";
import { coordinatorTopics, deriveTopics, type Topic, type TopicMove, type TopicPlace, topicName, topicPlace, topicPriority, turnSince } from "../harness/topics";
import { runningRunIdOf, type TailRead, useHarnessConversation } from "../harness/useHarnessConversation";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { FailedLine } from "./panel-cards";
import type { TaskPanelProps } from "./registry";
import { TopicCard } from "./topics-card";

export { TOPICS_PANEL_ID } from "../harness/topic-store";

/** The panel shows no transcript, so it reads only the newest messages. */
const TAIL: TailRead = { from: () => undefined };
/** Each list, its name and what it says when empty. */
const FILTERS = [
	["user", "topics.filterUser", "topics.emptyUser"],
	["agent", "topics.filterAgent", "topics.emptyAgent"],
	["finished", "topics.filterFinished", "topics.emptyFilter"],
] as const;
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

/** A coordinator's Topics tab: each thread with the user, apart from the agents' traffic. */
export function TopicsPanel({ taskId, task, presentation, tasks }: TaskPanelProps) {
	useCoordinatorQuestions();
	const media = useTaskMedia(task, task?.review);
	if (presentation !== "docked" || !task || !coordinatorTopics(task, taskId)) return null;
	return (
		<TaskMediaContext.Provider value={media}>
			<TopicsBody key={taskId} taskId={taskId} task={task} tasks={tasks ?? []} />
		</TaskMediaContext.Provider>
	);
}

interface Listed {
	topic: Topic;
	place: TopicPlace;
}

/** What the list holds in place: a node, and the card or row around it for when the node or both leave. */
interface Held {
	node: Element;
	top: number;
	card: Element;
	cardTop: number;
	next: Element | null;
}

/** What can give the turn back to the user: the agent's messages and open questions, and a message left unanswered. */
const givesBack = ({ discussion, open }: Topic): string[] => [...(discussion?.messages.filter((message) => message.from === "agent" || (!!message.state && !discussionWaits(message))) ?? []), ...open].map((each) => each.id);

/** The finished topics read since the view was entered. `next` is absent until the first page, null after the last. */
interface Pages {
	topics: HarnessDiscussion[];
	settled: HarnessSettledQuestion[];
	next?: FinishedTopicsCursor | null;
	loading: boolean;
	failed: boolean;
}
const UNREAD: Pages = { topics: [], settled: [], loading: false, failed: false };

function useFinishedPages(projectId: string, taskId: string) {
	const [pages, setPages] = useState(UNREAD);
	/** A page asked for before the view was left is dropped. */
	const entry = useRef(0);
	const read = async (after?: FinishedTopicsCursor) => {
		const mine = entry.current;
		setPages((now) => ({ ...now, loading: true, failed: false }));
		try {
			const page = await api.request.readFinishedHarnessTopics({ projectId, taskId, ...(after ? { after } : {}) });
			if (mine === entry.current) setPages((now) => ({ topics: [...now.topics, ...page.topics], settled: [...now.settled, ...page.settled], next: page.next, loading: false, failed: false }));
		} catch {
			if (mine === entry.current) setPages((now) => ({ ...now, loading: false, failed: true }));
		}
	};
	const reset = () => {
		entry.current++;
		setPages(UNREAD);
	};
	return { pages, read, reset };
}

function TopicsBody({ taskId, task, tasks }: { taskId: string; task: Task; tasks: readonly Task[] }) {
	const t = useT();
	const { state, reload, live } = useHarnessConversation(task.projectId, taskId, TAIL);
	const version = useSyncExternalStore(subscribeTopics, topicVersion);
	const view = topicView(taskId);
	const [, setDrawn] = useState(0);
	const redraw = () => setDrawn((drawn) => drawn + 1);
	const finished = useFinishedPages(task.projectId, taskId);
	const { pages } = finished;
	/** The cards of this visit of one list, in their places: they stay until another is chosen, whatever the agent does. */
	const drawn = useRef(new Map<string, Topic>());
	/** Where the user's own act took a topic, until the host's list says so too. */
	const acts = useRef(new Map<string, { to: TopicMove; turn: TopicTurn | undefined; heard: ReadonlySet<string> }>());
	/** The cards as last drawn: when the current one leaves, the one after it takes over. */
	const order = useRef<string[]>([]);
	const list = useRef<HTMLDivElement>(null);
	const cards = useRef(new Map<string, HTMLElement>());
	const held = useRef<Held | null>(null);
	/** The card the user's act is taking out of this list: its top is held where the act found it, moved only by scrolling. */
	const ending = useRef<{ key: string; top: number; scrolled: number } | null>(null);
	/** What each card folded in this visit of the tab. */
	const folds = useRef(new Map<string, ReadonlySet<string>>());
	const placed = useRef(false);
	/** "Show more" pressed from the keyboard: the first new row takes the focus. */
	const more = useRef<{ from: number; button: Element } | null>(null);

	useEffect(() => {
		setTopicsOnScreen(taskId, true);
		return () => setTopicsOnScreen(taskId, false);
	}, [taskId]);

	const conversation = state.status === "ready" ? state.conversation : null;
	const running = !!conversation && runningRunIdOf(conversation, live) !== null;
	const placeOf = (topic: Topic): TopicPlace => topicPlace(topic, !!topic.discussion && discussionUnread(taskId, topic.discussion));
	const listed: Listed[] = (conversation ? deriveTopics(conversation.discussions, conversation.questions, [...drawn.current.values()]) : []).map((topic) => {
		const act = acts.current.get(topic.key);
		if (act) {
			// The list still is as it was at the act: it must not bring the card back.
			if (topic.discussion?.turn === act.turn && givesBack(topic).every((id) => act.heard.has(id))) return { topic, place: act.to };
			acts.current.delete(topic.key);
		}
		return { topic, place: placeOf(topic) };
	});
	const byKey = new Map(listed.map((each) => [each.topic.key, each]));
	// A topic merged into another answers to its old id.
	const holder = (id: string) => listed.find(({ topic }) => topic.discussion && isThread(topic.discussion, id))?.topic.key ?? id;
	// The live list carries every anchored thread, so an anchored page copy it lacks was removed: none of its text stays.
	// A merged one is shown by the topic that took it.
	const kept = new Set(conversation?.discussions?.map((each) => each.id));
	const rows = pages.topics.filter((each) => (!each.anchor || kept.has(each.id)) && holder(each.id) === each.id);
	const asked = wantedTopic(taskId);
	const wanted = asked && holder(asked);
	if (wanted && conversation) {
		const found = byKey.get(wanted);
		// A topic that is over has its card in the Archive; else it is in the list whose turn it is.
		const over = found ? found.place === "none" && !!found.topic.discussion : rows.some((each) => each.id === wanted);
		view.current = wanted;
		if (over) view.opened.add(wanted);
		const to = over ? "finished" : found?.place === "agent" ? "agent" : "user";
		if (view.filter !== to) {
			view.filter = to;
			drawn.current.clear();
			held.current = null;
			order.current = [];
		}
	}
	const { filter } = view;
	const inFinished = filter === "finished";
	const paged = new Set(inFinished ? rows.map((each) => each.id) : []);
	const copies = new Map(inFinished ? deriveTopics(rows, { open: [], settled: pages.settled }).map((topic) => [topic.key, topic] as const) : []);
	// Under Finished: the pages' rows, newest first, each with the live version of its topic where there is one.
	const past: Listed[] = inFinished
		? [
				// An opened card the pages do not hold: finished since they were read, or they are still being read.
				...listed.filter(({ topic }) => view.opened.has(topic.key) && !paged.has(topic.key) && (topic.discussion?.turn === "none" || drawn.current.has(topic.key))),
				...rows.map(({ id }): Listed => {
					const copy = copies.get(id)!;
					const known = byKey.get(id);
					if (!known) return { topic: copy, place: placeOf(copy) };
					// The live topic wins, but the live list carries only the newest settled questions.
					const settled = new Map([...copy.settled, ...known.topic.settled].map((question) => [question.id, question]));
					return { ...known, topic: { ...known.topic, settled: [...settled.values()].sort((a, b) => a.at.localeCompare(b.at)) } };
				}),
			]
		: [];
	const cardList = inFinished
		? past.filter(({ topic }) => view.opened.has(topic.key))
		: [
				// A drawn card keeps its place; a new or returning one is added at the end.
				...[...drawn.current.keys()].flatMap((key) => byKey.get(key) ?? []),
				...listed.filter(({ topic, place }) => place === filter && !drawn.current.has(topic.key)).sort((a, b) => comparePriority(topicPriority(a.topic), topicPriority(b.topic)) || turnSince(a.topic, a.place).localeCompare(turnSince(b.topic, b.place))),
			];
	for (const { topic } of cardList) drawn.current.set(topic.key, topic);
	const cardOf = (key: string | null | undefined) => cardList.find(({ topic }) => topic.key === key);
	const left = view.current ? order.current.indexOf(view.current) : -1;
	const after = left < 0 ? undefined : order.current.slice(left + 1).find((key) => cardOf(key));
	const current = cardOf(view.current) ?? cardOf(after) ?? cardList.find(({ place }) => place === "user") ?? cardList[0];
	const currentKey = current?.topic.key ?? null;
	const count = (place: TopicPlace) => listed.filter((each) => each.place === place).length;
	const finishedCount = conversation?.finishedTopics ?? listed.filter(({ topic }) => topic.discussion?.turn === "none").length;

	const offset = (node: Element) => node.getBoundingClientRect().top - (list.current?.getBoundingClientRect().top ?? 0);
	const holdAt = (node: Element, card: Element) => {
		held.current = { node, top: offset(node), card, cardTop: offset(card), next: card.nextElementSibling };
	};
	const holdCard = (key: string | null) => {
		const end = ending.current;
		const leaving = end && cards.current.get(end.key);
		// Its own field would not do: a settled question shortens the card above it.
		if (leaving) {
			held.current = { node: leaving, top: end.top, card: leaving, cardTop: end.top, next: leaving.nextElementSibling };
			return;
		}
		const box = list.current;
		const active = document.activeElement;
		// The reply field in use stays put, as a chat's does; otherwise the current card's top.
		const reply = box?.contains(active) ? active?.closest("[data-topic-reply]")?.querySelector("textarea") : undefined;
		const node = reply ?? (key ? cards.current.get(key) : undefined);
		if (box && node) holdAt(node, reply?.closest("[data-topic]") ?? node);
		else held.current = null;
	};
	const remember = () => holdCard(currentKey);
	const restore = () => {
		const box = list.current;
		const hold = held.current;
		if (!box || !hold) return;
		const keep = (node: Element, top: number) => {
			box.scrollTop += offset(node) - top;
			// Not the user's scrolling.
			if (ending.current) ending.current.scrolled = box.scrollTop;
		};
		if (hold.node.isConnected) return keep(hold.node, hold.top);
		if (hold.card.isConnected) return keep(hold.card, hold.cardTop);
		// What stands in its place: the same topic's row or card, else the card that followed it.
		const same = box.querySelector(`[data-topic="${hold.card.getAttribute("data-topic")}"]`);
		if (same) return keep(same, Math.max(0, hold.cardTop));
		if (hold.next?.isConnected) keep(hold.next, Math.max(12, hold.cardTop));
	};
	// Whatever changed above what is held, it stays where the user sees it.
	useLayoutEffect(() => {
		order.current = cardList.map(({ topic }) => topic.key);
		const box = list.current;
		if (!box || !conversation) return;
		// The field in use left with its topic, merged into another: follow the words there.
		const node = held.current?.node;
		const gone = node && !node.isConnected && node.tagName === "TEXTAREA" ? node.closest("[data-topic]")?.getAttribute("data-topic") : null;
		const into = gone ? holder(gone) : null;
		if (into && into !== gone) return follow(into);
		if (!placed.current) {
			placed.current = true;
			const card = currentKey ? cards.current.get(currentKey) : undefined;
			// The list's 12 px gap stays above it, clear of the filter bar.
			if (card) box.scrollTop += offset(card) - 12;
		} else restore();
		if (currentKey) view.current = currentKey;
		remember();
	});
	useLayoutEffect(() => {
		const press = more.current;
		const first = press && rows[press.from];
		if (!press || !first) return;
		more.current = null;
		const active = document.activeElement;
		// The button left with the last page; elsewhere the focus is where the user took it.
		if (active === press.button || active === document.body) list.current?.querySelector<HTMLElement>(`[data-topic="${first.id}"]`)?.focus({ preventScroll: true });
	}, [pages.topics.length]);

	// Each entry of Finished reads its pages anew, and so does a restarted conversation.
	const sessionId = conversation?.sessionId;
	useEffect(() => {
		if (!inFinished || sessionId === undefined) return;
		void finished.read();
		return finished.reset;
	}, [inFinished, sessionId]);

	// A topic asked for from the chat or the Session tab comes into view with focus on it.
	useEffect(() => {
		if (!conversation) return;
		const key = takeWantedTopic(taskId);
		const node = key ? cards.current.get(holder(key)) : undefined;
		node?.scrollIntoView?.({ block: "nearest" });
		node?.focus({ preventScroll: true });
		if (node) remember();
	}, [version, !conversation, taskId]);

	// A card also grows without the list being drawn again: a reply's Markdown arrives late.
	useEffect(() => {
		const observer = new ResizeObserver(() => restore());
		for (const card of cards.current.values()) observer.observe(card);
		return () => observer.disconnect();
	});

	const scrolled = () => {
		const box = list.current;
		const end = ending.current;
		if (box && end) {
			end.top -= box.scrollTop - end.scrolled;
			end.scrolled = box.scrollTop;
		}
		remember();
	};
	const pick = (next: TopicFilter) => {
		// Choosing a list, the same one too, starts a new visit of it.
		drawn.current.clear();
		if (next === "finished" && inFinished) {
			finished.reset();
			void finished.read();
		}
		view.filter = next;
		held.current = null;
		ending.current = null;
		order.current = [];
		if (list.current) list.current.scrollTop = 0;
		redraw();
	};
	const focusReply = (card: HTMLElement | undefined) => card?.querySelector<HTMLElement>('[data-testid="topic-field"]')?.focus({ preventScroll: true });
	const follow = (key: string) => {
		view.current = key;
		const to = byKey.get(key)?.place === "agent" ? "agent" : "user";
		if (view.filter === "finished") view.opened.add(key);
		else if (view.filter !== to) {
			view.filter = to;
			drawn.current.clear();
		}
		held.current = null;
		redraw();
		requestAnimationFrame(() => {
			const node = cards.current.get(key);
			node?.scrollIntoView?.({ block: "nearest" });
			focusReply(node);
		});
	};
	/** The card opens where its row is, and nothing above it moves. */
	const openRow = (key: string, row: Element) => {
		view.opened.add(key);
		view.current = key;
		holdAt(row, row);
		redraw();
		requestAnimationFrame(() => focusReply(cards.current.get(key)));
	};
	const showMore = (event: MouseEvent<HTMLButtonElement>) => {
		if (pages.loading || !pages.next) return;
		// `detail` is 0 for a click from Enter or Space.
		more.current = event.detail === 0 ? { from: rows.length, button: event.currentTarget } : null;
		void finished.read(pages.next);
	};

	const drawCard = ({ topic, place }: Listed) => (
		<TopicCard
			key={topic.key}
			topic={topic}
			place={place}
			current={topic.key === currentKey}
			projectId={task.projectId}
			taskId={taskId}
			tasks={tasks}
			writable={!!conversation && !conversation.newerVersion && !task.hibernated}
			running={running}
			view={view}
			folds={folds.current}
			cardRef={(node) => {
				if (node) cards.current.set(topic.key, node);
				else cards.current.delete(topic.key);
			}}
			redraw={redraw}
			onCurrent={() => {
				if (view.current === topic.key) return;
				view.current = topic.key;
				holdCard(topic.key);
				redraw();
			}}
			onMoving={(to) => {
				const node = cards.current.get(topic.key);
				const box = list.current;
				// Pinned only where the move takes the card out of this list: words leave For you, not In progress.
				if (to && (to === "none" || view.filter === "user") && node && box) ending.current = { key: topic.key, top: offset(node), scrolled: box.scrollTop };
				else if (ending.current?.key === topic.key) ending.current = null;
				holdCard(topic.key);
			}}
			onActed={(moved, retried) => {
				// The card is still pinned as the act found it: held so for the last time.
				if (ending.current) holdCard(ending.current.key);
				ending.current = null;
				if (moved) {
					// Without a thread nothing is left to wait for.
					const to = topic.discussion ? moved : "none";
					acts.current.set(topic.key, { to, turn: topic.discussion?.turn, heard: new Set(givesBack(topic).filter((id) => id !== retried)) });
					// Words leave For you only; a closed topic leaves any list.
					if (to === "none" || view.filter === "user") drawn.current.delete(topic.key);
				}
				redraw();
			}}
			reload={reload}
		/>
	);
	const opened = (item: Listed | undefined) => !!item && view.opened.has(item.topic.key);

	return (
		<div className="flex h-full min-h-0 flex-col [container-type:inline-size]" data-help-id="workspace.topics" data-testid="topics-panel">
			<div role="group" aria-label={t("topics.filterLabel")} className="mx-3 mt-3 flex max-w-[calc(100%-1.5rem)] shrink-0 self-start overflow-hidden rounded-lg border border-edge">
				{FILTERS.map(([value, label]) => (
					<button
						key={value}
						type="button"
						aria-pressed={filter === value}
						onClick={() => pick(value)}
						title={t(label)}
						// Narrow or wordy (es, ru, pt-BR): the words give way, never the counts, and the row never wraps.
						className={`flex min-h-[30px] min-w-0 items-center gap-1.5 border-s border-edge px-2.5 pb-0.5 [@container(max-width:26rem)]:px-2 text-xs transition-colors first:border-s-0 ${filter === value ? "bg-accent-fill text-white" : "text-fg-2 hover:bg-raised-hover hover:text-fg"} ${TOUCH_TARGET} ${FOCUS}`}
						data-testid={`topic-filter-${value}`}
					>
						<span className="truncate">{t(label)}</span>
						<span className="shrink-0 tabular-nums opacity-80">{value === "finished" ? finishedCount : count(value)}</span>
					</button>
				))}
			</div>
			<OpenableTopics.Provider value={[...(conversation?.discussions ?? []), ...rows]}>
			<div ref={list} onScroll={scrolled} onFocus={remember} onBlur={remember} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 [overflow-anchor:none]" data-testid="topic-list">
				{state.status === "loading" && <p className="text-xs text-fg-3">{t("sessionPanel.loading")}</p>}
				{state.status === "failed" && <FailedLine message={t("sessionPanel.loadFailed")} onRetry={() => void reload()} />}
				{!inFinished && cardList.map(drawCard)}
				{past.length > 0 && (
					<ul className="flex shrink-0 flex-col">
						{past.map((item, at) =>
							opened(item) ? (
								<li key={item.topic.key} className="flex flex-col py-3 first:pt-0 last:pb-0">
									{drawCard(item)}
								</li>
							) : (
								// Neighbouring rows make one block; an opened card parts it.
								<li key={item.topic.key} className={`overflow-hidden border-x border-t border-edge bg-elevated ${at === 0 || opened(past[at - 1]) ? "rounded-t-xl" : ""} ${at === past.length - 1 || opened(past[at + 1]) ? "rounded-b-xl border-b" : ""}`}>
									<FinishedRow topic={item.topic} tasks={tasks} projectId={task.projectId} onOpen={(row) => openRow(item.topic.key, row)} />
								</li>
							),
						)}
					</ul>
				)}
				{inFinished && !!conversation && pages.next === undefined && !pages.failed && <p className="text-xs text-fg-3" data-testid="topic-loading">{t("sessionPanel.loading")}</p>}
				{inFinished && pages.failed && <FailedLine message={t("sessionPanel.loadFailed")} onRetry={() => void finished.read(pages.next ?? undefined)} />}
				{inFinished && !pages.failed && pages.next && (
					<div className="flex shrink-0 items-center gap-2">
						<button type="button" onClick={showMore} aria-busy={pages.loading} className={`flex min-h-8 items-center rounded-lg px-2 text-xs font-medium text-accent hover:bg-accent/10 hover:text-accent-emphasis ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-more">
							{t("topics.showMore")}
						</button>
						<span className="text-xs tabular-nums text-fg-3" data-testid="topic-shown">{pages.loading ? t("sessionPanel.loading") : t("topics.shownOf", { shown: String(rows.filter((each) => (byKey.get(each.id)?.topic.discussion?.turn ?? "none") === "none").length), total: String(finishedCount) })}</span>
					</div>
				)}
				{(inFinished ? pages.next === null && past.length === 0 : !!conversation && cardList.length === 0) && (
					<p className="text-xs text-fg-3" data-testid="topic-empty">{t(!inFinished && listed.length === 0 && !finishedCount ? "topics.empty" : FILTERS.find(([value]) => value === filter)![2])}</p>
				)}
			</div>
			</OpenableTopics.Provider>
		</div>
	);
}

/** A finished topic as one line: what was asked and about which task, then what the user answered. */
function FinishedRow({ topic, tasks, projectId, onOpen }: { topic: Topic; tasks: readonly Task[]; projectId: string; onOpen: (row: Element) => void }) {
	const t = useT();
	const [locale] = useLocale();
	const seq = topic.discussion?.taskSeq;
	const task = seq === undefined ? undefined : tasks.find((each) => each.projectId === projectId && each.seq === seq);
	const last = topic.settled[topic.settled.length - 1];
	const asked = plainRefs(last?.question ?? topicName(topic, t("topics.picture")));
	const time = task ? null : clockDated(topic.at, locale);
	const answer = last?.answer ? plainRefs(answerWithoutNote(last.answer)) : "";
	return (
		<button type="button" onClick={(event) => onOpen(event.currentTarget)} title={t("topics.openRow")} className={`grid w-full grid-cols-[minmax(0,1fr)_minmax(0,38%)] items-center gap-x-6 px-3 py-2.5 text-start text-xs leading-5 text-fg hover:bg-raised-hover ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-row" data-topic={topic.key}>
			<span className="min-w-0">
				<span className="block [overflow-wrap:anywhere]">{asked}</span>
				{task && <span className="block truncate text-fg-3">{getTaskTitle(task)}</span>}
				{time && (
					<time dateTime={time.iso} title={time.full} className="block truncate tabular-nums text-fg-3">
						{time.label}
					</time>
				)}
			</span>
			{answer ? (
				<span className="max-w-full justify-self-end rounded-[10px] bg-accent/[0.16] px-3 py-1 [overflow-wrap:anywhere]">{answer}</span>
			) : (
				<span className="justify-self-end pe-3 text-fg-3">{t(topic.discussion?.messages.some((message) => message.from === "agent") ? "topics.answeredRow" : "topics.closedRow")}</span>
			)}
		</button>
	);
}
