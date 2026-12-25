import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WaitingCard } from "../../shared/waiting-cards";
import Tooltip from "../components/Tooltip";
import { type TFunction, useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { HarnessIcon } from "./HarnessIcon";

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60";
const STEP = `${FOCUS_RING} grid min-w-8 shrink-0 place-items-center text-warning-strong transition-colors hover:bg-warning/15 max-sm:min-w-[44px] [@media(pointer:coarse)]:min-w-[44px]`;
const MINUTE_MS = 60_000;
const CLOCK_MS = 15_000;

export const waitingTaskLabel = ({ task }: WaitingCard): string => (task.seq > 0 ? `#${task.seq}${task.variantIndex == null ? "" : `-${task.variantIndex}`}` : "");

/** What waits, in a few words: the request itself is read on its card. */
export function waitingCardText(t: TFunction, card: WaitingCard): string {
	const task = waitingTaskLabel(card);
	return card.kind === "permission" ? t("waitingCards.permission", { task }) : t("waitingCards.offer", { task });
}

function useMinutesLeft(until: string | undefined): number | null {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!until) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
		return () => clearInterval(timer);
	}, [until]);
	return until ? Math.max(0, Math.ceil((Date.parse(until) - now) / MINUTE_MS)) : null;
}

/**
 * The cards that wait out of sight, one at a time: a click goes to the one named and the next click to the one after it.
 * `newest`: the last one that came. The arrow names the next without moving the chat. It never answers: a request is read in full on its card first.
 */
export function WaitingLine({ cards, newest, projectId, taskId, onShow, onGone }: { cards: readonly WaitingCard[]; newest: string | null; projectId: string; taskId: string; onShow: (card: WaitingCard) => void; onGone: () => void }) {
	const t = useT();
	const [picked, setPicked] = useState<string | null>(null);
	/** The one last gone to, and what stood after it then: the line moves on from there. */
	const [after, setAfter] = useState<readonly string[]>([]);
	const [busy, setBusy] = useState(false);
	const focused = useRef(false);
	const gone = useRef(onGone);
	gone.current = onGone;
	useLayoutEffect(() => () => {
		// The line goes while the keyboard stands on it: focus moves on instead of dropping to the page.
		if (!focused.current) return;
		queueMicrotask(() => {
			if (!document.activeElement || document.activeElement === document.body) gone.current();
		});
	}, []);
	// One that came since is named by its urgency, not after a round begun without it.
	const [arrived, setArrived] = useState(newest);
	if (arrived !== newest) {
		setArrived(newest);
		setPicked(null);
		setAfter([]);
	}
	const next = after.map((key) => cards.find((card) => card.key === key)).find((card) => card !== undefined);
	const card = cards.find(({ key }) => key === picked) ?? next ?? cards[0];
	const minutes = useMinutesLeft(card?.kind === "permission" ? card.until : undefined);
	if (!card) return null;
	const at = cards.indexOf(card);
	const following = [...cards.slice(at + 1), ...cards.slice(0, at)];
	const left = minutes === null ? null : minutes > 1 ? t.plural("waitingCards.minutesLeft", minutes) : t("waitingCards.lastMinute");
	const position = cards.length > 1 ? t("waitingCards.position", { at: String(at + 1), total: String(cards.length) }) : null;
	const putAway = async () => {
		if (busy) return;
		setBusy(true);
		try {
			await api.request.putAwayMessageOffer({ projectId, taskId, offerId: card.cardId });
		} catch (error) {
			toast.error(t("waitingCards.putAwayFailed", { error: String((error as Error)?.message ?? error) }));
		} finally {
			setBusy(false);
		}
	};
	// The composer keeps its focus, and with it the draft's caret and the phone's keyboard, until a card takes it.
	const keepFocus = (event: React.MouseEvent) => event.preventDefault();
	return (
		<div
			role="group"
			aria-label={t("waitingCards.label")}
			className="flex min-h-9 w-full min-w-0 shrink-0 items-stretch overflow-hidden rounded-[0.625rem] bg-warning/10 [container-type:inline-size] text-sm-plus max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			onFocus={() => { focused.current = true; }}
			onBlur={() => { focused.current = false; }}
			data-testid="waiting-line"
			data-kind={card.kind}
		>
			<button
				type="button"
				className={`${FOCUS_RING} flex min-w-0 flex-1 items-center gap-2.5 rounded-[inherit] px-3 py-1.5 text-left transition-colors hover:bg-warning/15`}
				onMouseDown={keepFocus}
				onClick={() => {
					setPicked(null);
					setAfter(following.map(({ key }) => key));
					onShow(card);
				}}
				data-testid="waiting-line-show"
			>
				<HarnessIcon name={card.kind === "permission" ? "shield-question" : "send-horizontal"} className="size-3.5 shrink-0 text-warning-strong" />
				{/* On a phone the task and the time left go under what is asked, so neither is cut to nothing. */}
				<span className="flex min-w-0 flex-1 flex-col [@container(min-width:34rem)]:flex-row [@container(min-width:34rem)]:items-baseline [@container(min-width:34rem)]:gap-2">
					<span className="min-w-0 truncate font-semibold text-warning-strong [@container(min-width:34rem)]:shrink-0">{waitingCardText(t, card)}</span>
					<span className="flex min-w-0 flex-1 items-baseline gap-2 text-fg-2 max-sm:text-xs">
						<span className="min-w-0 flex-1 truncate" data-testid="waiting-line-task">{card.task.title}</span>
						{left && <span className="shrink-0 whitespace-nowrap text-xs tabular-nums" data-testid="waiting-line-left">{left}</span>}
					</span>
				</span>
				{position && <span className="shrink-0 whitespace-nowrap text-xs font-semibold tabular-nums text-warning-strong" data-testid="waiting-line-position">{position}</span>}
				<span className="sr-only">{t("waitingCards.show")}</span>
			</button>
			{following.length > 0 && (
				<Tooltip content={t("waitingCards.next")} placement="top">
					<button type="button" aria-label={t("waitingCards.next")} className={STEP} onMouseDown={keepFocus} onClick={() => setPicked(following[0].key)} data-testid="waiting-line-next">
						<HarnessIcon name="chevron-right" className="size-4" />
					</button>
				</Tooltip>
			)}
			{card.kind === "offer" && (
				<Tooltip content={t("waitingCards.putAway")} placement="top">
					<button type="button" aria-label={t("waitingCards.putAwayOf", { task: waitingTaskLabel(card) })} aria-disabled={busy || undefined} className={`${STEP} aria-disabled:opacity-60`} onMouseDown={keepFocus} onClick={() => void putAway()} data-testid="waiting-line-put-away">
						<HarnessIcon name="x" className="size-3.5" />
					</button>
				</Tooltip>
			)}
		</div>
	);
}
