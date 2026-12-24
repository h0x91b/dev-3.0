import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
	activeBudget,
	actingBudget,
	type AdjustReason,
	BUDGET_FIELDS,
	type BudgetField,
	budgetOnModel,
	budgetPreview,
	budgetProblems,
	type HarnessContextBudget,
	type HarnessContextBudgets,
	MIN_COMPACT_BUDGET,
	type ModelContext,
	sameBudget,
	startingBudget,
	type WindowSource,
} from "../../shared/harness-context-budget";
import type { HarnessModelOption } from "../../shared/harness-conversation";
import type { TFunction, TranslationKey } from "../i18n";
import { useLocale, useT } from "../i18n";
import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail } from "../state";
import { overlayKit } from "../ui-kit/usePopover";
import { formatTokens } from "./composer-commands";
import { formatExact, limitRanges, mergeLimits } from "./context-limits";
import { HarnessIcon } from "./HarnessIcon";
import { LimitSlider } from "./LimitSlider";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

/** Saves over the set the window showed; `changed`: another window saved first and nothing was written. */
export type SaveContextLimits = (expected: HarnessContextBudgets, next: HarnessContextBudgets) => Promise<{ changed: boolean }>;

const LABEL: Record<BudgetField, TranslationKey> = { target: "harness.limitTarget", cleanup: "harness.limitCleanup", compact: "harness.limitCompact", ceiling: "harness.limitCeiling" };
const HINT: Record<BudgetField, TranslationKey> = { target: "harness.limitTargetHint", cleanup: "harness.limitCleanupHint", compact: "harness.limitCompactHint", ceiling: "harness.limitCeilingHint" };
const MOST: Record<WindowSource, TranslationKey> = { window: "harness.limitMostWindow", listed: "harness.limitMostListed", dev3: "harness.limitMostDev3", refused: "harness.limitMostRefused" };
const REASON: Record<AdjustReason, TranslationKey> = { window: "harness.limitWhyWindow", listed: "harness.limitWhyListed", dev3: "harness.limitWhyDev3", refused: "harness.limitWhyRefused", pi: "harness.limitWhyPi" };
/** The settings row's value: where the chat's next turn compacts. */
export function contextLimitsSummary(t: TFunction, budgets: HarnessContextBudgets, context: ModelContext): string {
	const { compactAt } = actingBudget(activeBudget(budgets), context);
	return compactAt === null ? t("harness.limitsRowOff") : t("harness.limitsRowCompacts", { tokens: formatTokens(compactAt) });
}

interface HarnessContextLimitsProps {
	budgets: HarnessContextBudgets;
	/** The model the next turn runs, as the account lists it. */
	model: HarnessModelOption & { context: ModelContext };
	/** What the context holds now; null when not known. */
	contextTokens: number | null;
	running: boolean;
	onSave: SaveContextLimits;
}

/**
 * The token limits of dev3 chats: one shared set, or this chat's own with the box ticked. The sliders stand where the
 * limits act on this model; stored numbers it cannot run are named below, and only a point the user moves replaces them.
 */
export function HarnessContextLimits({ budgets, model, contextTokens, running, onSave }: HarnessContextLimitsProps) {
	const t = useT();
	const [locale] = useLocale();
	const id = useId();
	const exact = (tokens: number) => formatExact(tokens, locale);
	/** Where each moved slider stands; one left alone follows the stored set, a change from another window included. */
	const [moved, setMoved] = useState<Partial<HarnessContextBudget>>({});
	const [ownPick, setOwnPick] = useState<boolean | null>(null);
	/** The stored sets the first edit was made over. */
	const [seen, setSeen] = useState<HarnessContextBudgets | null>(null);
	const [saving, setSaving] = useState(false);
	const [said, setSaid] = useState<{ text: string; failed?: true } | null>(null);

	const own = ownPick ?? budgets.chat !== null;
	const base: HarnessContextBudget = (own ? budgets.chat : null) ?? budgets.shared ?? startingBudget(model.context);
	const fitted = budgetOnModel(base, model.context);
	const edits: Partial<HarnessContextBudget> = Object.fromEntries(BUDGET_FIELDS.filter((field) => moved[field] !== undefined && moved[field] !== fitted[field]).map((field) => [field, moved[field]]));
	const edited = Object.keys(edits).length > 0;
	const merged = edited ? mergeLimits(base, edits, fitted, model.context) : base;
	const draft = merged ?? { ...fitted, ...edits };
	const dirty = edited || own !== (budgets.chat !== null);
	const valid = merged !== null && Object.keys(budgetProblems(draft)).length === 0;
	/** Where the sliders stand: a move can bring a stored number the model could not run before into effect. */
	const shown = budgetOnModel(draft, model.context);
	const canApply = dirty && valid && !saving;
	const ranges = limitRanges(shown, model.context);
	const movedOn = dirty && seen !== null && !(sameBudget(seen.shared, budgets.shared) && sameBudget(seen.chat, budgets.chat));

	const acting = dirty || activeBudget(budgets) ? shown : actingBudget(null, model.context);
	const reasons = [...new Set(BUDGET_FIELDS.flatMap((field) => acting.adjusted[field] ?? []))];
	const preview = dirty && valid ? budgetPreview(acting, contextTokens) : null;
	const modelName = model.name || `${model.provider}/${model.id}`;

	// The kit caps the panel at the height it measured when placing it: a note may grow it.
	// Never under a drag: the panel grows upward and would carry the slider away from the pointer.
	const dragging = useRef(false);
	useEffect(() => {
		if (!dragging.current) overlayKit().scheduleReposition();
	});
	useEffect(() => {
		const release = () => {
			if (!dragging.current) return;
			dragging.current = false;
			overlayKit().scheduleReposition();
		};
		const ends = ["pointerup", "pointercancel"];
		for (const end of ends) window.addEventListener(end, release, true);
		return () => {
			for (const end of ends) window.removeEventListener(end, release, true);
		};
	}, []);

	const touch = () => {
		setSaid(null);
		if (!dirty) setSeen(budgets);
	};
	const clear = () => {
		setMoved({});
		setOwnPick(null);
		setSeen(null);
	};
	const save = async (next: HarnessContextBudgets, done: TranslationKey) => {
		setSaving(true);
		setSaid(null);
		try {
			const { changed } = await onSave(budgets, next);
			if (changed) return setSaid({ text: t("harness.limitsChangedElsewhere") });
			clear();
			setSaid({ text: t(done) });
		} catch (err) {
			setSaid({ text: t("harness.limitsSaveFailed", { error: String((err as Error)?.message ?? err) }), failed: true });
		} finally {
			setSaving(false);
		}
	};
	const apply = (event: FormEvent) => {
		event.preventDefault();
		if (!canApply) return;
		void save(own ? { shared: budgets.shared, chat: draft } : { shared: edited ? draft : budgets.shared, chat: null }, own ? "harness.limitsSavedChat" : edited ? "harness.limitsSavedAll" : "harness.limitsResetChat");
	};
	const inherits = own && budgets.chat !== null;
	const canReset = (own ? budgets.chat !== null : budgets.shared !== null || budgets.chat !== null) && !saving;
	const reset = () => {
		if (!canReset) return;
		void save({ shared: own ? budgets.shared : null, chat: null }, inherits ? "harness.limitsResetChat" : "harness.limitsResetAll");
	};

	return (
		<form onSubmit={apply} noValidate aria-labelledby={`${id}-title`} aria-busy={saving} data-testid="harness-context-limits">
			<div className="popover-title" id={`${id}-title`}>{t("harness.limits")}</div>
			<p className="px-2.5 pb-1 text-xs leading-normal text-fg-2 text-pretty">{t("harness.limitsIntro")}</p>
			{BUDGET_FIELDS.map((field) => (
				<div key={field} className="px-2.5 pt-1">
					<div className="flex items-baseline justify-between gap-3">
						<label htmlFor={`${id}-${field}`} className="text-sm text-fg">{t(LABEL[field])}</label>
						<span aria-hidden="true" className={`shrink-0 text-sm tabular-nums ${field in edits ? "font-medium text-fg" : "text-fg-2"}`} data-testid={`harness-limit-${field}-value`}>
							{exact(shown[field])}
						</span>
					</div>
					<p id={`${id}-${field}-hint`} className="text-xs leading-snug text-fg-2 text-pretty">{t(HINT[field])}</p>
					<LimitSlider
						id={`${id}-${field}`}
						value={shown[field]}
						start={fitted[field]}
						most={model.context.most}
						range={ranges[field]}
						valueText={t("harness.limitTokens", { tokens: exact(shown[field]) })}
						describedBy={`${id}-${field}-hint`}
						onGrab={() => { dragging.current = true; }}
						onChange={(value) => {
							touch();
							setMoved((current) => ({ ...current, [field]: value }));
						}}
						testId={`harness-limit-${field}`}
					/>
				</div>
			))}
			<p className="px-2.5 pb-1.5 text-xs leading-normal text-fg-2 text-pretty" data-testid="harness-limits-most">
				{t(MOST[model.context.mostFrom], { model: modelName, tokens: exact(model.context.most) })}
			</p>
			<hr />
			<label className={`flex cursor-pointer items-center gap-2.5 px-2.5 py-1.5 text-sm text-fg ${POPOVER_TOUCH_TARGET}`}>
				<input
					type="checkbox"
					checked={own}
					aria-describedby={`${id}-scope`}
					onChange={(event) => {
						const { checked } = event.target;
						touch();
						setOwnPick(checked);
						// Going back shows what every chat runs on: this chat's numbers are never carried over to the others.
						if (!checked) setMoved({});
					}}
					data-testid="harness-limits-own"
				/>
				{t("harness.limitsOwn")}
			</label>
			<p id={`${id}-scope`} aria-live="polite" className={`min-h-[calc(2lh+0.375rem)] px-2.5 pb-1.5 text-xs leading-normal text-pretty ${!own && edited ? "font-medium text-fg" : "text-fg-2"}`} data-testid="harness-limits-scope">
				{t(own ? "harness.limitsScopeOwn" : edited ? "harness.limitsScopeAllEdited" : budgets.chat ? "harness.limitsScopeBack" : "harness.limitsScopeAll")}
			</p>
			{/* Room for one note, so the first move of a slider does not shift the sliders. */}
			<div aria-live="polite" className="flex min-h-[calc(2lh+0.125rem)] flex-col gap-1.5 px-2.5 text-xs leading-normal text-fg-2 text-pretty [&>p]:pb-0.5">
				{reasons.length > 0 && (
					<p data-testid="harness-limits-acting">
						{t(edited ? "harness.limitsWillStore" : "harness.limitsStored", { model: modelName, target: exact(draft.target), cleanup: exact(draft.cleanup), compact: exact(draft.compact), ceiling: exact(draft.ceiling) })}{" "}
						{reasons.map((reason) => t(REASON[reason])).join(" ")}
					</p>
				)}
				{dirty && !valid && <p className="font-medium text-danger" data-testid="harness-limits-invalid">{t("harness.limitsInvalid", { tokens: exact(MIN_COMPACT_BUDGET) })}</p>}
				{model.context.saved && !activeBudget(budgets) && !dirty && (
					<p data-testid="harness-limits-saved">
						{t("harness.limitsFromAccount")}{" "}
						<button
							type="button"
							onClick={() => window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: "accounts" } }))}
							className="!inline !w-auto !min-h-0 !p-0 !text-xs !text-accent underline underline-offset-2 hover:!bg-transparent hover:!text-accent-emphasis"
						>
							{t("harness.openAccounts")}
						</button>
					</p>
				)}
				{model.context.pi.off && <p data-testid="harness-limits-pi-off">{t("harness.limitsPiOff")}</p>}
				{!model.context.pi.off && model.context.pi.reserve !== null && !activeBudget(budgets) && !dirty && acting.compactAt !== null && <p data-testid="harness-limits-pi">{t("harness.limitsPiDecides", { tokens: exact(acting.compactAt) })}</p>}
				{dirty && shown.compact > model.context.standard.compact && <p data-testid="harness-limits-larger">{t("harness.limitsLarger")}</p>}
				{preview && contextTokens !== null && (
					<p className="flex items-start gap-1.5 font-medium text-fg" data-testid="harness-limits-preview">
						<HarnessIcon name="triangle-alert" className="mt-0.5 size-3.5 shrink-0 text-warning-strong" />
						{t(preview === "compact" ? "harness.limitsPreviewCompact" : "harness.limitsPreviewCleanup", { tokens: formatTokens(contextTokens) })}
					</p>
				)}
				{movedOn && !said && <p className="font-medium text-fg" data-testid="harness-limits-moved">{t("harness.limitsMovedOn")}</p>}
				{running && dirty && <p>{t("harness.limitsNextMessage")}</p>}
			</div>
			<div className="flex gap-1.5 px-2.5 pb-2 pt-2">
				<button type="submit" data-popover-keep-open aria-disabled={!canApply || undefined} className={`primary !w-auto flex-1 !justify-center aria-disabled:cursor-default aria-disabled:opacity-40 ${canApply ? "!bg-accent-fill !text-white" : "!bg-transparent !text-fg shadow-[inset_0_0_0_1px_rgb(var(--border-default))]"} ${POPOVER_TOUCH_TARGET}`} data-testid="harness-limits-apply">
					{t(!own && edited ? "harness.limitsApplyAll" : "harness.limitsApply")}
				</button>
				<button type="button" data-popover-keep-open aria-disabled={!canReset || undefined} onClick={reset} className={`!w-auto flex-1 !justify-center !text-center aria-disabled:cursor-default aria-disabled:!bg-transparent aria-disabled:!text-fg-muted ${POPOVER_TOUCH_TARGET}`} data-testid="harness-limits-reset">
					{t(inherits ? "harness.limitsReset" : "harness.limitsResetDefaults")}
				</button>
			</div>
			<p role={said?.failed ? "alert" : "status"} className={`px-2.5 text-xs text-pretty ${said ? "pb-2" : ""} ${said?.failed ? "text-danger" : "text-fg-2"}`} data-testid="harness-limits-said">
				{said?.text}
			</p>
		</form>
	);
}
