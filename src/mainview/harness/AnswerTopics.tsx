/**
 * The profile topics an answer is about, as one quiet label on its turn line, and the card a click opens: the whole
 * scale per topic, and a rewrite of just this answer (`profile-level-label-under-answers` decision). Hidden in streamer
 * mode: it says how well the user knows things. A level the agent recorded for this answer shows open under the last one
 * (`agents-rate-the-user-first` decision).
 */
import { createContext, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MAX_ANSWER_TOPICS, type HarnessAnswerTopic } from "../../shared/harness-answer-topics";
import { KNOWLEDGE_LEVELS, type KnowledgeLevel, type ProfileTopic, sameTopic } from "../../shared/user-profile";
import { registerBackLayer } from "../back-navigation";
import { useT } from "../i18n";
import { api } from "../rpc";
import { OPEN_SETTINGS_SECTION_EVENT } from "../state";
import { useStreamerMode } from "../streamer-mode";
import { toast } from "../toast";
import { profileEditError } from "../user-profile-errors";
import { showUserProfile, useLiveUserProfile } from "../user-profile-live";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { overlayScaleUp } from "../zoom";
import { SMALL_ACTION } from "./small-action";
import { TOUCH_TARGET } from "./touch-target";

/** What the chat lets an answer's card do. */
export interface AnswerActions {
	projectId: string;
	taskId: string;
	canRewrite: boolean;
	/** A turn runs, so its own text would pass for the last answer: a rewrite then names the answer it means. */
	working: boolean;
	send: (text: string) => Promise<void>;
	/** The labels just left the chat, the pressed button with them. */
	onHidden: () => void;
}
export const AnswerActionsContext = createContext<AnswerActions | null>(null);

interface ShownTopic {
	topic: ProfileTopic;
	written?: KnowledgeLevel;
}
/** A change made here, for its Undo: the record before it, and as it left it. */
interface Change {
	before: ProfileTopic;
	after: ProfileTopic;
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent";
const GHOST = `inline-flex min-h-7 items-center rounded-md px-2 text-left text-xs font-medium hover:bg-overlay-hover hover:text-fg ${FOCUS} ${TOUCH_TARGET}`;
const GAP = 8;
const EDGE = 12;

const openProfile = () => window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: "profile" }));

function Bars({ level }: { level?: KnowledgeLevel }) {
	const reached = level ? KNOWLEDGE_LEVELS.indexOf(level) : -1;
	return (
		<span aria-hidden className="inline-flex shrink-0 items-center gap-0.5">
			{KNOWLEDGE_LEVELS.map((step, index) => <span key={step} className={`h-1 w-2 rounded-full ${index <= reached ? "bg-profile" : "bg-profile/25"}`} />)}
		</span>
	);
}

/**
 * `newest`: the last answer, whose label rests in sight and says the level the next one gets. An older answer's says the
 * level it was written for.
 */
export function AnswerTopics({ topics, newest, reveal, opening }: { topics: readonly HarnessAnswerTopic[]; newest: boolean; reveal: string; opening: string }) {
	const t = useT();
	const streamer = useStreamerMode();
	const profile = useLiveUserProfile();
	const [open, setOpen] = useState(false);
	const [changes, setChanges] = useState<Changes>({});
	const trigger = useRef<HTMLButtonElement>(null);
	if (streamer || !profile?.enabled || profile.answerLabels === false) return null;
	// The last answer shows what the agent recorded as it is; once a newer one is there, the label is enough.
	const guesses = newest ? topics.filter((topic) => topic.guess) : [];
	const shown = topics.filter((topic) => !guesses.includes(topic)).slice(0, MAX_ANSWER_TOPICS).flatMap(({ id, level }): ShownTopic[] => {
		const topic = profile.topics.find((each) => each.id === id);
		return topic ? [{ topic, written: level }] : [];
	});
	const rows = guesses.length > 0 && <LevelGuesses guesses={guesses} topics={profile.topics} changes={changes} setChanges={setChanges} />;
	if (shown.length === 0) return rows || null;
	const [main] = shown;
	const level = newest ? main.topic.level : main.written;
	const more = shown.length - 1;
	return (
		<>
			<button
				ref={trigger}
				type="button"
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label={`${main.topic.name}${level ? `: ${t(`userProfile.answer.level.${level}`)}` : ""}${more > 0 ? `, ${t.plural("userProfile.answer.more", more)}` : ""}. ${t("userProfile.answer.change")}`}
				onClick={() => setOpen(!open)}
				data-testid="harness-answer-topics"
				className={`inline-flex min-h-7 min-w-0 max-w-full items-center gap-2 rounded-md px-2 text-xs text-fg-2 hover:bg-raised-hover hover:text-fg ${FOCUS} ${TOUCH_TARGET} ${open ? "bg-raised-hover text-fg" : newest ? "" : reveal}`}
			>
				<Bars level={level} />
				<span className="flex min-w-0">
					<span className="truncate">{main.topic.name}</span>
					{level && <span className="shrink-0">: {t(`userProfile.answer.level.${level}`)}</span>}
				</span>
				{more > 0 && <span className="shrink-0 tabular-nums">+{more}</span>}
			</button>
			{open && <TopicsCard shown={shown} newest={newest} opening={opening} changes={changes} setChanges={setChanges} trigger={trigger} onClose={() => setOpen(false)} />}
			{rows}
		</>
	);
}

/** The levels the agent recorded while it worked on this answer, open to be corrected: a scale, why, and Remove. */
function LevelGuesses({ guesses, topics, changes, setChanges }: { guesses: readonly HarnessAnswerTopic[]; topics: readonly ProfileTopic[]; changes: Changes; setChanges: SetChanges }) {
	const t = useT();
	const root = useRef<HTMLDivElement>(null);
	const { save, pick, undo, said } = useLevelEdits(root, changes, setChanges);
	/** Removed here, for their Undo. */
	const [removed, setRemoved] = useState<Readonly<Record<string, ProfileTopic>>>({});
	const focus = (id: string, selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-topic="${CSS.escape(id)}"] ${selector}`)?.focus());

	const remove = (topic: ProfileTopic) => save(async () => {
		showUserProfile(await api.request.editUserProfile({ edit: { type: "deleteTopic", id: topic.id } }));
		setRemoved((current) => ({ ...current, [topic.id]: topic }));
		focus(topic.id, "button");
	});
	const bringBack = (topic: ProfileTopic) => save(async () => {
		showUserProfile(await api.request.editUserProfile({ edit: { type: "returnTopic", topic } }));
		setRemoved(({ [topic.id]: _back, ...rest }) => rest);
		focus(topic.id, '[aria-pressed="true"]');
	});

	return (
		<div ref={root} className="flex min-w-0 basis-full flex-col gap-3 pb-1 pt-2 empty:hidden">
			{guesses.map(({ id, guess }) => {
				const topic = topics.find((each) => each.id === id);
				const gone = removed[id];
				if (!topic && !gone) return null;
				if (!topic) return (
					<div key={id} data-topic={id} data-testid="harness-level-guess" className="flex flex-wrap items-center gap-x-2 text-xs text-fg-2">
						<p role="status" className="min-w-0 break-words">{t("userProfile.guess.removed", { name: gone.name })}</p>
						<button type="button" onClick={() => void bringBack(gone)} className={`${GHOST} shrink-0 text-fg-2`}>{t("userProfile.answer.undo")}</button>
					</div>
				);
				const change = changes[id];
				const undoable = !!change && sameTopic(change.after, topic);
				// Set by the user elsewhere, or here before the chat was reopened: no longer a guess.
				if (topic.setBy === "person" && !undoable) return null;
				const name = t(`userProfile.answer.level.${topic.level}`);
				const status = undoable ? t("userProfile.answer.now", { level: name }) : said[id] ? t(said[id] === "undone" ? "userProfile.answer.undone" : "userProfile.answer.already", { level: name }) : null;
				return (
					<section key={id} data-topic={id} data-testid="harness-level-guess" aria-label={t("userProfile.guess.title", { name: topic.name })} className="min-w-0 text-xs text-fg-2">
						<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
							<h4 className="min-w-0 break-words font-semibold text-fg max-sm:basis-full">{topic.name}</h4>
							<div role="group" aria-label={t("userProfile.levelOf", { name: topic.name })} className="flex gap-0.5 rounded-lg bg-raised p-0.5">
								{KNOWLEDGE_LEVELS.map((step) => (
									<button key={step} type="button" aria-pressed={step === topic.level} data-level={step} onClick={() => pick({ topic }, step)} className={`min-h-7 rounded-md px-2 text-xs ${FOCUS} ${TOUCH_TARGET} ${step === topic.level ? "bg-profile/15 font-semibold text-profile" : "text-fg-2 hover:bg-raised-hover hover:text-fg"}`}>
										{t(`userProfile.level.${step}`)}
									</button>
								))}
							</div>
							{undoable
								? <button type="button" onClick={() => void undo({ topic })} className={`${GHOST} text-fg-2`}>{t("userProfile.answer.undo")}</button>
								: <button type="button" onClick={() => void remove(topic)} aria-label={t("userProfile.guess.removeOf", { name: topic.name })} className={`${GHOST} text-fg-2`}>{t("userProfile.guess.remove")}</button>}
						</div>
						<p role="status" className="mt-1 break-words leading-relaxed">
							{status ?? t(guess?.previous ? "userProfile.guess.changed" : "userProfile.guess.new", { reason: topic.reason ?? "" })}
						</p>
						{guess?.first && (
							<p className="mt-1 max-w-[48rem] leading-relaxed text-fg-3">
								{t("userProfile.notice.first")} <button type="button" onClick={openProfile} className={`rounded font-medium text-profile underline underline-offset-2 ${FOCUS}`}>{t("userProfile.notice.open")}</button>
							</p>
						)}
					</section>
				);
			})}
		</div>
	);
}

type Changes = Readonly<Record<string, Change>>;
type SetChanges = (update: (current: Changes) => Changes) => void;

interface TopicsCardProps {
	shown: readonly ShownTopic[];
	newest: boolean;
	opening: string;
	changes: Changes;
	setChanges: SetChanges;
	trigger: RefObject<HTMLButtonElement | null>;
	onClose: () => void;
}

/** Above the label, or below it when there is more room; never past the window, whatever the topics take. */
function useCardPlace(card: RefObject<HTMLElement | null>, trigger: RefObject<HTMLElement | null>, scale: number) {
	const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
	useLayoutEffect(() => {
		const put = () => {
			const at = trigger.current?.getBoundingClientRect();
			const own = card.current;
			if (!at || !own) return;
			const above = at.top - GAP - EDGE;
			const below = innerHeight - at.bottom - GAP - EDGE;
			const over = above >= own.scrollHeight * scale || above >= below;
			const left = Math.max(EDGE, Math.min(at.left, innerWidth - own.offsetWidth * scale - EDGE));
			setPlace({ left: left / scale, maxHeight: Math.max(over ? above : below, 160) / scale, ...(over ? { bottom: (innerHeight - at.top + GAP) / scale } : { top: (at.bottom + GAP) / scale }) });
		};
		put();
		window.addEventListener("resize", put);
		window.addEventListener("scroll", put, true);
		return () => {
			window.removeEventListener("resize", put);
			window.removeEventListener("scroll", put, true);
		};
	}, [card, trigger, scale]);
	return place;
}

type Said = Readonly<Record<string, "same" | "already" | "undone">>;

/** Setting a topic's level and undoing it, for the card and for a guess under the answer; `root` holds both their scales. */
function useLevelEdits(root: RefObject<HTMLElement | null>, changes: Changes, setChanges: SetChanges) {
	const t = useT();
	const actions = useContext(AnswerActionsContext);
	const saving = useRef(false);
	/** What the last press came to, by topic: said in its status line. */
	const [said, setSaid] = useState<Said>({});

	async function save(run: () => Promise<void>) {
		if (saving.current || !actions) return;
		saving.current = true;
		try {
			await run();
		} catch (err) {
			toast.error(profileEditError(t, err), { source: "settings" });
		} finally {
			saving.current = false;
		}
	}
	const say = (id: string, what?: "same" | "already" | "undone") => setSaid(({ [id]: _was, ...rest }) => (what ? { ...rest, [id]: what } : rest));

	const undo = ({ topic, written }: ShownTopic) => save(async () => {
		const change = changes[topic.id];
		if (!change || !actions) return;
		showUserProfile(await api.request.setAnswerLevel({ projectId: actions.projectId, taskId: actions.taskId, edit: { type: "restoreTopic", topic: change.before, current: change.after }, written }));
		setChanges(({ [topic.id]: _undone, ...rest }) => rest);
		say(topic.id, "undone");
		// The Undo button is gone: its topic's scale keeps the focus.
		root.current?.querySelector<HTMLElement>(`[data-topic="${CSS.escape(topic.id)}"] [data-level="${change.before.level}"]`)?.focus();
	});
	const pick = (item: ShownTopic, level: KnowledgeLevel) => {
		const { topic, written } = item;
		if (topic.level === level) return say(topic.id, written === level ? "same" : "already");
		const change = changes[topic.id];
		const known = change && sameTopic(change.after, topic) ? change : undefined;
		// Back to where it was is an Undo: who set the level, and why, come back too.
		if (known?.before.level === level) return void undo(item);
		void save(async () => {
			if (!actions) return;
			const next = await api.request.setAnswerLevel({ projectId: actions.projectId, taskId: actions.taskId, edit: { type: "setLevel", id: topic.id, level }, written });
			const after = next.topics.find((each) => each.id === topic.id);
			if (after) setChanges((current) => ({ ...current, [topic.id]: { before: known?.before ?? topic, after } }));
			say(topic.id);
			showUserProfile(next);
		});
	};
	return { save, pick, undo, said };
}

function TopicsCard({ shown, newest, opening, changes, setChanges, trigger, onClose }: TopicsCardProps) {
	const t = useT();
	const actions = useContext(AnswerActionsContext);
	const card = useRef<HTMLDivElement>(null);
	const scale = useRef(overlayScaleUp()).current;
	const place = useCardPlace(card, trigger, scale);
	const { save, pick, undo, said } = useLevelEdits(card, changes, setChanges);
	const single = shown.length === 1;

	const close = () => {
		onClose();
		trigger.current?.focus();
	};
	const closeRef = useRef(close);
	closeRef.current = close;
	useOverlayLayer(card, { onDismiss: () => closeRef.current(), triggerRef: trigger });
	useEffect(() => registerBackLayer(() => closeRef.current()), []);
	useEffect(() => {
		card.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
		const outside = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (!card.current?.contains(target) && !trigger.current?.contains(target)) onCloseRef.current();
		};
		document.addEventListener("pointerdown", outside, true);
		return () => document.removeEventListener("pointerdown", outside, true);
	}, [trigger]);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	const rewrite = (how: "simpler" | "deeper") => {
		if (!actions?.canRewrite) return;
		close();
		void actions.send((newest && !actions.working) || !opening ? t(`userProfile.answer.prompt.${how}`) : t(`userProfile.answer.promptOlder.${how}`, { opening }));
	};
	const hide = () => save(async () => {
		showUserProfile(await api.request.editUserProfile({ edit: { type: "answerLabels", shown: false } }));
		actions?.onHidden();
		toast.info(t("userProfile.answer.hidden"), { onClick: openProfile, clickLabel: t("userProfile.answer.open") });
	});
	const blocked = !actions?.canRewrite;

	return createPortal(
		<div
			ref={card}
			role="dialog"
			aria-label={t("userProfile.answer.title")}
			data-testid="harness-answer-topics-card"
			className="fixed z-[100] w-[21rem] max-sm:w-[24rem] overflow-y-auto overscroll-contain rounded-2xl bg-overlay p-4 shadow-popover"
			style={{ ...(place ?? { left: 0, top: 0, visibility: "hidden" }), maxWidth: `calc((100vw - ${2 * EDGE}px) / ${scale})`, ...(scale === 1 ? {} : { zoom: scale }) }}
		>
			{single && <h4 className="break-words text-sm font-semibold text-fg">{shown[0].topic.name}</h4>}
			<p className={`text-xs leading-relaxed text-fg-3 ${single ? "mt-1" : ""}`}>{t(single ? "userProfile.answer.intro" : "userProfile.answer.introMany")}</p>
			{shown.map((item) => {
				const { topic, written } = item;
				const change = changes[topic.id];
				const undoable = !!change && sameTopic(change.after, topic);
				const what = said[topic.id];
				const name = t(`userProfile.answer.level.${topic.level}`);
				return (
					<section key={topic.id} data-topic={topic.id} data-testid="harness-answer-topic" aria-label={topic.name} className={single ? "mt-2" : "mt-3"}>
						{!single && <h4 className="break-words text-sm font-semibold text-fg">{topic.name}</h4>}
						<div role="group" aria-label={t("userProfile.levelOf", { name: topic.name })} className="-mx-1.5 mt-1 grid grid-cols-[repeat(3,minmax(0,1fr))] gap-1">
							{KNOWLEDGE_LEVELS.map((step) => (
								<button
									key={step}
									type="button"
									aria-pressed={step === topic.level}
									data-level={step}
									onClick={() => pick(item, step)}
									className={`min-h-11 rounded-lg px-1.5 text-left text-xs hover:bg-overlay-hover motion-safe:active:scale-[0.96] motion-safe:transition-transform ${FOCUS} ${TOUCH_TARGET}`}
								>
									<span aria-hidden className={`block h-1.5 rounded-full ${step === topic.level ? "bg-profile" : step === written ? "bg-profile/20 ring-1 ring-inset ring-profile" : "bg-profile/20"}`} />
									<span className={`mt-1.5 block truncate ${step === topic.level ? "font-semibold text-profile" : "text-fg-2"}`}>{t(`userProfile.level.${step}`)}</span>
									{step === written && <span className="sr-only">, {t("userProfile.answer.written")}</span>}
								</button>
							))}
						</div>
						<div className="mt-1 flex min-h-8 items-center justify-between gap-2 text-xs text-fg-2">
							<p role="status">
								{what === "same" ? t("userProfile.answer.same") : what === "already" ? t("userProfile.answer.already", { level: name }) : what === "undone" ? t("userProfile.answer.undone", { level: name }) : undoable ? t("userProfile.answer.now", { level: name }) : t(`userProfile.answer.effect.${topic.level}`)}
							</p>
							{undoable && <button type="button" onClick={() => void undo(item)} className={`${GHOST} shrink-0 text-fg-2`} data-testid="harness-answer-topic-undo">{t("userProfile.answer.undo")}</button>}
						</div>
					</section>
				);
			})}
			<section aria-labelledby="answer-topics-only" className="mt-3 border-t border-edge/50 pt-3">
				<h4 id="answer-topics-only" className="text-xs text-fg-3">{t("userProfile.answer.only")}</h4>
				<div className="mt-2 flex flex-wrap gap-2">
					{(["simpler", "deeper"] as const).map((how) => (
						<button key={how} type="button" aria-disabled={blocked} aria-describedby={blocked ? "answer-topics-blocked" : undefined} onClick={() => rewrite(how)} className={SMALL_ACTION} data-testid={`harness-answer-${how}`}>
							{t(`userProfile.answer.${how}`)}
						</button>
					))}
				</div>
				{blocked && <p id="answer-topics-blocked" className="mt-2 text-xs text-fg-3">{t("userProfile.answer.unavailable")}</p>}
			</section>
			<div className="-mx-2 mt-3 flex flex-wrap justify-between border-t border-edge/50 pt-2">
				<button type="button" onClick={() => void hide()} className={`${GHOST} text-fg-3`}>{t("userProfile.answer.hide")}</button>
				<button type="button" onClick={() => { onClose(); openProfile(); }} className={`${GHOST} text-fg-3`}>{t("userProfile.answer.open")}</button>
			</div>
		</div>,
		document.body,
	);
}

const OPENING_CHARS = 80;
/** How an older answer began, to name it in a rewrite: its first line of words, never a UI or chart block. */
export function answerOpening(blocks: readonly { kind: string; text?: string }[]): string {
	for (const block of blocks) {
		if (block.kind !== "text" || !block.text) continue;
		for (const line of block.text.replace(/^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1[^\n]*$|$(?![\s\S]))/gm, "").split("\n")) {
			const words = line.replace(/^[\s#>*+-]+/, "").replace(/[*_`~|]/g, "").trim();
			if (!/\p{L}{2}/u.test(words)) continue;
			return words.length > OPENING_CHARS ? `${[...words].slice(0, OPENING_CHARS).join("").trimEnd()}…` : words;
		}
	}
	return "";
}
