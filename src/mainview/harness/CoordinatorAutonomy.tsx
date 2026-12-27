/** What a coordinator decides itself: a row of the model menu with its own page, for this board, and the table in Settings. */
import { useCallback, useEffect, useRef, useState } from "react";
import { type CoordinatorAutonomyView, DECISION_KINDS, type DecisionKind } from "../../shared/coordinator-autonomy";
import { type TranslationKey, useT } from "../i18n";
import { api } from "../rpc";
import { FailedLine } from "../task-panels/panel-cards";
import { toast } from "../toast";
import { HarnessIcon } from "./HarnessIcon";
import { SMALL_ACTION } from "./small-action";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

export const KIND_LABELS: Record<DecisionKind, { name: TranslationKey; short: TranslationKey; examples: TranslationKey }> = {
	details: { name: "autonomy.details", short: "autonomy.detailsShort", examples: "autonomy.detailsExamples" },
	course: { name: "autonomy.course", short: "autonomy.courseShort", examples: "autonomy.courseExamples" },
	look: { name: "autonomy.look", short: "autonomy.lookShort", examples: "autonomy.lookExamples" },
	behaviour: { name: "autonomy.behaviour", short: "autonomy.behaviourShort", examples: "autonomy.behaviourExamples" },
};

export type CoordinatorAutonomyState = { view: CoordinatorAutonomyView | null; failed: boolean; save: (projectId: string | null, kinds: DecisionKind[] | null) => void; reload: () => void };

/** Read when `read` changes, never at 0; a press shows at once and goes to the host in the order made. */
export function useCoordinatorAutonomy(read: number): CoordinatorAutonomyState {
	const t = useT();
	const [view, setView] = useState<CoordinatorAutonomyView | null>(null);
	const [failed, setFailed] = useState(false);
	const queue = useRef(Promise.resolve());
	const saving = useRef(0);
	const reload = useCallback(() => {
		setFailed(false);
		Promise.resolve().then(() => api.request.getCoordinatorAutonomy()).then((next) => saving.current === 0 && setView(next), () => setFailed(true));
	}, []);
	useEffect(() => {
		if (read > 0) reload();
	}, [read, reload]);
	const save = (projectId: string | null, kinds: DecisionKind[] | null) => {
		setView((now) => now && (projectId === null
			? { ...now, all: kinds ?? [] }
			: { ...now, boards: kinds ? (now.boards.some((board) => board.projectId === projectId) ? now.boards.map((board) => (board.projectId === projectId ? { ...board, kinds } : board)) : [...now.boards, { projectId, name: "", kinds }]) : now.boards.filter((board) => board.projectId !== projectId) }));
		saving.current++;
		queue.current = queue.current.then(async () => {
			let next: CoordinatorAutonomyView | null = null;
			try {
				next = await api.request.setCoordinatorAutonomy({ projectId, kinds });
			} catch (error) {
				toast.error(t("autonomy.saveFailed", { error: String((error as Error)?.message ?? error) }));
			}
			if (--saving.current > 0) return;
			// The switches never show what is not in force.
			if (next) setView(next);
			else reload();
		});
	};
	return { view, failed, save, reload };
}

const toggled = (kinds: readonly DecisionKind[], kind: DecisionKind): DecisionKind[] => DECISION_KINDS.filter((each) => (each === kind) !== kinds.includes(each));

function Box({ on }: { on: boolean }) {
	return (
		<span aria-hidden className={`grid size-4 shrink-0 place-items-center rounded border ${on ? "border-accent-fill bg-accent-fill text-white" : "border-edge-active"}`}>
			{on && <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="m3.5 8.5 3 3 6-7" /></svg>}
		</span>
	);
}

function AlwaysYours({ className = "" }: { className?: string }) {
	const t = useT();
	return (
		<p className={`flex items-start gap-2.5 text-xs text-fg-2 text-pretty ${className}`}>
			<HarnessIcon name="lock-keyhole" className="mx-px mt-px size-3.5 shrink-0" />
			{t("autonomy.always")}
		</p>
	);
}

const kindsOn = (view: CoordinatorAutonomyView, projectId: string) => {
	const own = view.boards.find((board) => board.projectId === projectId)?.kinds;
	return { own, kinds: own ?? view.all };
};

/** The model menu's one row for it, in a coordinator's chat: how much is on for this board. */
export function CoordinatorAutonomyRow({ autonomy: { view }, projectId, onOpen }: { autonomy: CoordinatorAutonomyState; projectId: string; onOpen: () => void }) {
	const t = useT();
	const on = view && kindsOn(view, projectId).kinds.length;
	return (
		<button type="button" data-popover-keep-open data-settings-row="autonomy" onClick={onOpen} className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`} data-testid="harness-settings-autonomy">
			<span className="min-w-0 truncate text-fg">{t("autonomy.title")}</span>
			<span className="ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-2">
				{on !== null && <span>{on === DECISION_KINDS.length ? t("autonomy.rowAll") : on ? t("autonomy.rowCount", { on: String(on), total: String(DECISION_KINDS.length) }) : t("autonomy.rowNothing")}</span>}
				<span aria-hidden className="w-3 shrink-0 text-center">›</span>
			</span>
		</button>
	);
}

/** Behind that row: the switches in force on this board, and whose they are. */
export function CoordinatorAutonomyMenu({ autonomy: { view, failed, save, reload }, projectId }: { autonomy: CoordinatorAutonomyState; projectId: string }) {
	const t = useT();
	if (failed) return <div className="px-2.5 py-1"><FailedLine message={t("autonomy.loadFailed")} onRetry={reload} /></div>;
	if (!view) return null;
	const { own, kinds } = kindsOn(view, projectId);
	const scopes = [{ label: t("autonomy.scopeAll"), on: !own, pick: () => own && save(projectId, null) }, { label: t("autonomy.scopeOwn"), on: !!own, pick: () => !own && save(projectId, [...view.all]) }];
	return (
		<div role="group" aria-label={t("autonomy.title")} data-testid="autonomy-menu">
			<div className="popover-title">{t("autonomy.title")}</div>
			<div role="group" aria-label={t("autonomy.scope")} className="mx-1 mb-1 grid grid-cols-2 gap-1 rounded-lg bg-base/50 p-1">
				{scopes.map(({ label, on, pick }, index) => (
					<button key={index} type="button" data-popover-keep-open aria-pressed={on} onClick={pick} className={`!min-h-[28px] !justify-center !px-2 !py-1 !text-xs ${POPOVER_TOUCH_TARGET} ${on ? "!bg-accent/20 !text-fg" : ""}`} data-testid={`autonomy-scope-${index ? "board" : "all"}`}>{label}</button>
				))}
			</div>
			{DECISION_KINDS.map((kind) => (
				<button key={kind} type="button" role="checkbox" aria-checked={kinds.includes(kind)} data-popover-keep-open onClick={() => save(own ? projectId : null, toggled(kinds, kind))} className={`!min-h-[30px] !gap-2.5 !py-1 ${POPOVER_TOUCH_TARGET}`} data-testid={`autonomy-${kind}`}>
					<Box on={kinds.includes(kind)} />
					<span className="min-w-0 truncate"><span className="text-fg">{t(KIND_LABELS[kind].name)}</span> <span className="text-xs text-fg-2">{t(KIND_LABELS[kind].short)}</span></span>
				</button>
			))}
			<AlwaysYours className="px-2.5 pb-1 pt-1.5" />
		</div>
	);
}

/** In Settings: the switches for all boards, each with examples, and the boards that have their own. */
export function CoordinatorAutonomySetting() {
	const t = useT();
	const { view, failed, save, reload } = useCoordinatorAutonomy(1);
	const summary = (kinds: readonly DecisionKind[]) => (kinds.length === DECISION_KINDS.length ? t("autonomy.allFour") : kinds.length ? kinds.map((kind) => t(KIND_LABELS[kind].name)).join(", ") : t("autonomy.nothing"));
	return (
		<div data-testid="coordinator-autonomy">
			<p className="mb-2 block text-sm font-semibold text-fg">{t("autonomy.settingTitle")}</p>
			<p className="mb-3 text-sm text-fg-3">{t("autonomy.settingDesc")}</p>
			{failed && <FailedLine message={t("autonomy.loadFailed")} onRetry={reload} />}
			{view && (
				<div role="group" aria-label={t("autonomy.settingTitle")} className="overflow-hidden rounded-xl border border-edge">
					{DECISION_KINDS.map((kind) => {
						const on = view.all.includes(kind);
						return (
							<button key={kind} type="button" role="checkbox" aria-checked={on} onClick={() => save(null, toggled(view.all, kind))} className={`flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-edge/60 px-4 py-2 text-left text-sm transition-colors hover:bg-raised-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60 ${on ? "bg-accent/10" : ""}`} data-testid={`autonomy-setting-${kind}`}>
								<Box on={on} />
								<span className="w-32 shrink-0 font-medium text-fg">{t(KIND_LABELS[kind].name)}</span>
								<span className="min-w-0 flex-[1_1_12rem] text-fg-2">{t(KIND_LABELS[kind].examples)}</span>
								<span className={`shrink-0 text-xs font-medium ${on ? "text-success" : "text-warning-strong"}`}>{t(on ? "autonomy.decides" : "autonomy.asks")}</span>
							</button>
						);
					})}
					<AlwaysYours className="px-4 py-3" />
				</div>
			)}
			{view && view.boards.length > 0 && (
				<div className="mt-4">
					<p className="mb-1 text-sm font-semibold text-fg">{t("autonomy.boardsTitle")}</p>
					<ul>
						{view.boards.map((board) => (
							<li key={board.projectId} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-edge/60 py-2 text-sm last:border-b-0" data-testid="autonomy-board">
								<span className="min-w-0 flex-1 truncate font-medium text-fg">{board.name}</span>
								<span className="text-fg-2">{summary(board.kinds)}</span>
								<button type="button" className={SMALL_ACTION} aria-label={t("autonomy.followAllOf", { board: board.name })} onClick={() => save(board.projectId, null)}>{t("autonomy.followAll")}</button>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
