import { useEffect, useId, useRef, useState } from "react";
import { HIDDEN_MENU_WAIT_MS, type PermissionAsk, type PermissionItemView, type PermissionState } from "../../shared/permission-requests";
import { permissionCardKey } from "../../shared/waiting-cards";
import { SettingsRefLink } from "../components/SettingsRefLink";
import { TaskSeqLink } from "../components/TaskSeqLink";
import { type TranslationKey, useT } from "../i18n";
import { openTaskBySeq } from "../task-ref-open";
import { HARNESS_MEASURE } from "./column";
import { TOUCH_TARGET } from "./touch-target";
import { CARD_ID_ATTR, useWaitingCardPlace } from "./waiting-cards";
import { type PermissionCardHandle, usePermissionCard } from "./usePermissionCard";

/** A request that appears under a moving pointer never takes that click. */
const CLICK_GUARD_MS = 400;
/** From here on a scrolling box says how long it is, so nothing that runs sits unseen below the fold. */
const COUNTED_LINES = 12;
const MINUTE_MS = 60_000;

const ASKS: Record<PermissionAsk, TranslationKey> = {
	command: "permissionCard.ask.command",
	write: "permissionCard.ask.write",
	edit: "permissionCard.ask.edit",
	read: "permissionCard.ask.read",
	fetch: "permissionCard.ask.fetch",
	tool: "permissionCard.ask.tool",
};

function outcomeKey({ state, subagent, denyStops }: PermissionItemView): TranslationKey | null {
	switch (state.kind) {
		case "open": return null;
		case "reconnecting": return "permissionCard.reconnecting";
		case "lost": return "permissionCard.lost";
		case "allowed": return state.ran ? "permissionCard.allowedRan" : "permissionCard.allowed";
		case "denied": return !denyStops ? "permissionCard.deniedCall" : subagent ? "permissionCard.deniedSubagent" : "permissionCard.denied";
		case "answered-elsewhere": return "permissionCard.answeredElsewhere";
		case "moved":
			if (state.reason === "other-hook") return denyStops ? "permissionCard.otherHookClaude" : "permissionCard.otherHookCodex";
			return state.reason === "timeout" ? "permissionCard.movedTimeout" : "permissionCard.movedOpened";
		case "gone": return "permissionCard.gone";
	}
}

const TONE: Partial<Record<PermissionState["kind"], string>> = {
	allowed: "text-success-strong", "answered-elsewhere": "text-warning-strong", moved: "text-warning-strong", gone: "text-warning-strong", lost: "text-warning-strong",
};

const label = ({ task }: PermissionItemView) => `#${task.seq}${task.variantIndex == null ? "" : `-${task.variantIndex}`}`;

function useNow(active: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), MINUTE_MS / 2);
		return () => clearInterval(timer);
	}, [active]);
	return now;
}

/**
 * Other tasks' permission requests, answered here by the user's click alone (`show_permission_requests`). No button is
 * primary, none takes the focus, and there is no "always allow": like dev3 Agent's own approvals. Everything shown
 * comes from the host, nothing from the call's arguments.
 */
export function PermissionCard({ cardId, projectId, taskId }: { cardId: string; projectId: string; taskId: string }) {
	const t = useT();
	const id = useId();
	const handle = usePermissionCard(projectId, taskId, cardId);
	const { card, error, reload } = handle;
	const items = card?.items ?? [];
	const open = items.filter(({ state }) => state.kind === "open").length;
	const now = useNow(open > 0);
	const heading =
		items.length <= 1 ? t("permissionCard.heading")
		: open === 0 ? t("permissionCard.headingDone")
		: open === items.length ? t.plural("permissionCard.headingMany", items.length)
		: t("permissionCard.headingSome", { open: String(open), total: String(items.length) });
	return (
		<section className={`dev3-ui card ${HARNESS_MEASURE}`} aria-labelledby={`${id}-heading`} aria-busy={!card && !error} data-testid="permission-card" {...{ [CARD_ID_ATTR]: cardId }}>
			<h4 id={`${id}-heading`} className="text-xs font-semibold text-fg-3">{heading}</h4>
			{!card && !error && <p className="mb-0 mt-2 text-sm text-fg-3">{t("permissionCard.loading")}</p>}
			{error && (
				<div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm text-danger">
					<span className="min-w-0 break-words">{t("permissionCard.failed", { error })}</span>
					<button type="button" onClick={reload} className={TOUCH_TARGET}>{t("permissionCard.retry")}</button>
				</div>
			)}
			{items.length > 0 && (
				<ul className="m-0 flex list-none flex-col p-0">
					{items.map((item, index) => (
						<Request key={item.id} item={item} handle={handle} now={now} className={index ? "-mx-2 mt-4 border-0 border-t border-solid border-edge px-2 pt-4" : "-mx-2 mt-3 px-2"} />
					))}
				</ul>
			)}
		</section>
	);
}

function Request({ item, handle, now, className }: { item: PermissionItemView; handle: PermissionCardHandle; now: number; className: string }) {
	const t = useT();
	const id = useId();
	const { task, state } = item;
	const place = useWaitingCardPlace(permissionCardKey(item.id));
	const open = state.kind === "open";
	const busy = handle.busy !== null;
	const shownAt = useRef(0);
	const status = useRef<HTMLParagraphElement>(null);
	const hadFocus = useRef(false);
	useEffect(() => {
		if (open) shownAt.current = performance.now();
		// The buttons go once one did its job: a keyboard user standing on one lands on the outcome, not on the page.
		else if (hadFocus.current) {
			hadFocus.current = false;
			status.current?.focus({ preventScroll: true });
		}
	}, [open]);
	const minutes = Math.max(0, Math.floor((now - Date.parse(item.since)) / MINUTE_MS));
	const where = [
		task.projectName, item.agent, item.subagent && t("permissionCard.subagent"),
		open && (minutes > 0 ? t.plural("permissionCard.waiting", minutes) : t("permissionCard.waitingNow")),
	].filter(Boolean).join(" · ");
	const guarded = (action: () => void) => () => {
		if (busy || performance.now() - shownAt.current < CLICK_GUARD_MS) return;
		action();
	};
	const openTerminal = async () => {
		if (open) await handle.release(item.id);
		await openTaskBySeq({ seq: task.seq, projectId: task.projectId, taskId: task.taskId }, { t });
	};
	const outcome = outcomeKey(item);
	const goesToTerminal = state.kind === "moved" || state.kind === "lost";
	// The composer keeps its focus, and with it the draft's caret and the phone's keyboard.
	const button = { type: "button" as const, onMouseDown: (event: React.MouseEvent) => event.preventDefault(), "aria-disabled": busy || undefined };
	const shape = `text-sm ${TOUCH_TARGET} aria-disabled:cursor-default aria-disabled:opacity-60`;
	return (
		<li {...place} aria-labelledby={`${id}-task ${id}-ask`} className={className} data-testid="permission-request" data-state={state.kind}>
			<div id={`${id}-task`} className="flex min-w-0 items-baseline gap-2" data-testid="permission-task">
				{task.seq > 0 && <span className="shrink-0 text-sm font-semibold"><TaskSeqLink seq={task.seq} projectId={task.projectId} taskId={task.taskId} label={label(item)} preview /></span>}
				<div className="min-w-0">
					<p className="m-0 truncate text-sm font-medium text-fg" title={task.title}>{task.title}</p>
					<p className="m-0 truncate text-xs text-fg-3">{where}</p>
				</div>
			</div>
			<p id={`${id}-ask`} className={`m-0 mt-3 text-sm ${open ? "font-semibold text-fg" : "text-fg-3"}`}>{t(ASKS[item.ask])}</p>
			<Text id={`${id}-body`} text={item.body} name={t(ASKS[item.ask])} dim={!open} />
			{open && (
				<>
					<p className="m-0 mt-2 break-words text-xs text-fg-3 text-pretty">
						{item.reason ? <>{t("permissionCard.reason")} <span className="text-fg-2">“{item.reason}”</span></> : t("permissionCard.noReason")}
					</p>
					{state.screen ? (
						<div className="mt-3" data-testid="permission-screen">
							<p className="m-0 text-xs text-fg-3">{t("permissionCard.screen")}</p>
							<Text id={`${id}-screen`} text={state.screen} name={t("permissionCard.screen")} tall />
						</div>
					) : (
						<p id={`${id}-unread`} className="m-0 mt-2 text-xs text-warning-strong text-pretty" data-testid="permission-unread">{t(state.until ? "permissionCard.unreadHidden" : "permissionCard.unread")}</p>
					)}
					<div className="mt-3 flex flex-wrap items-center gap-2" onFocus={() => { hadFocus.current = true; }} onBlur={() => { hadFocus.current = false; }}>
						<button {...button} onClick={guarded(() => void handle.answer(item.id, "allow"))} aria-describedby={`${id}-task ${id}-ask ${id}-body ${id}-note`} className={shape} data-testid="permission-allow">{t("permissionCard.allow")}</button>
						<button {...button} onClick={guarded(() => void handle.answer(item.id, "deny"))} aria-describedby={`${id}-task ${id}-ask ${id}-body ${id}-note`} className={`ghost ${shape}`} data-testid="permission-deny">{t(item.denyStops ? "permissionCard.deny" : "permissionCard.denyCall")}</button>
						<button {...button} onClick={guarded(() => void openTerminal())} aria-describedby={`${id}-task`} className={`ghost sm:ml-auto ${shape}`} data-testid="permission-open">{t("permissionCard.openTerminal")}</button>
					</div>
					<p id={`${id}-note`} className="m-0 mt-2 text-xs text-fg-3 text-pretty">
						{state.until ? t.plural("permissionCard.noteHidden", HIDDEN_MENU_WAIT_MS / MINUTE_MS) : t("permissionCard.note")}
					</p>
				</>
			)}
			{/* Always there, so a screen reader hears the outcome as it is written. */}
			<p ref={status} tabIndex={-1} role="status" className={outcome ? `m-0 mt-2.5 break-words text-xs outline-none ${TONE[state.kind] ?? "text-fg-3"}` : "sr-only"} data-testid="permission-status">
				{outcome && t(outcome, { minutes: String(HIDDEN_MENU_WAIT_MS / MINUTE_MS) })}
			</p>
			{/* Only a Codex request can be answered here past another hook, and only the ones asked from then on. */}
			{state.kind === "moved" && state.reason === "other-hook" && !item.denyStops && (
				<p className="m-0 mt-2 break-words text-xs text-fg-3 text-pretty" data-testid="permission-setting">
					{t("permissionCard.otherHookSetting")} <SettingsRefLink name="codex-chat-with-permission-hooks" />
				</p>
			)}
			{(goesToTerminal || item.hasNext) && (
				<div className="mt-3 flex flex-wrap items-center gap-2">
					{item.hasNext && <button {...button} onClick={() => !busy && void handle.next(item.id)} className={shape} data-testid="permission-next">{t("permissionCard.next")}</button>}
					{goesToTerminal && <button {...button} onClick={() => !busy && void openTerminal()} className={shape} data-testid="permission-open">{t("permissionCard.openTerminal")}</button>}
				</div>
			)}
		</li>
	);
}

function Text({ id, text, name, dim = false, tall = false }: { id: string; text: string; name: string; dim?: boolean; tall?: boolean }) {
	const t = useT();
	const lines = text.split("\n").length;
	return (
		<>
			<pre id={id} tabIndex={0} role="group" aria-label={name} className={`m-0 mt-1.5 overflow-auto whitespace-pre-wrap rounded-md bg-base px-2.5 py-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] ${tall ? "max-h-96" : "max-h-60"} ${dim ? "text-fg-3" : "text-fg-2"}`}>{text}</pre>
			{!tall && lines > COUNTED_LINES && <p className="m-0 mt-1 text-xs text-fg-3" data-testid="permission-lines">{t.plural("permissionCard.lines", lines)}</p>}
		</>
	);
}
