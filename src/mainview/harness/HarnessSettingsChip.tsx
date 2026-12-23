import type { Dev3Mode } from "../../shared/dev3-agent";
import type { HarnessContextBudgets } from "../../shared/harness-context-budget";
import { HarnessPermissions } from "./HarnessPermissions";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { defaultEffortOf, type HarnessAccountStatus, type HarnessComposerAccount, type HarnessComposerChoice, type HarnessModelOption, type HarnessModelRef, type HarnessThinkingLevel, sameModelOn } from "../../shared/harness-conversation";
import type { HarnessSignInKind } from "../../shared/harness-accounts";
import { useT } from "../i18n";
import { overlayKit, usePopover } from "../ui-kit/usePopover";
import { formatTokens } from "./composer-commands";
import { effortLabelKey } from "./effort-labels";
import { EffortSlider } from "./EffortSlider";
import { mustPickModel, nextModelOf } from "./effort-step";
import type { AccountSwitchPlan } from "./account-switch";
import HarnessAccountName from "./HarnessAccountName";
import { contextLimitsSummary, HarnessContextLimits, type SaveContextLimits } from "./HarnessContextLimits";
import HarnessModelList from "./HarnessModelList";
import { POPOVER_TOUCH_TARGET } from "./touch-target";
import { ChatTextSizeControl } from "./ChatTextSizeControl";
import { HarnessIcon } from "./HarnessIcon";
import { McpSettingsRow } from "./McpSettingsRow";
import { newestPerGptClass } from "./model-quick-list";

/** What a `/model`, `/thinking` or the Context tab asks the chip to open on; `n` changes on every ask. */
export interface SettingsChipOpen {
	view: "main" | "model" | "context";
	focus?: "effort";
	n: number;
}

/** How many models the panel lists before "More models…". */
const SHORTLIST_SIZE = 4;

interface ShortlistRow {
	key: string;
	label: string;
	contextWindow: number | undefined;
	checked: boolean;
	/** null for a current model the list lacks: it can only stay checked. */
	pick: HarnessModelRef | null;
}


/** Stands in for an account label inside a translated sentence, so the label can be wrapped for streamer mode. */
const ACCOUNT_SLOT = "\u2060account\u2060";
function withPrivateAccount(text: string, label: string): ReactNode {
	const at = text.indexOf(ACCOUNT_SLOT);
	if (at < 0) return text;
	return (
		<>
			{text.slice(0, at)}
			<span className="streamer-private">{label}</span>
			{text.slice(at + ACCOUNT_SLOT.length)}
		</>
	);
}

const sameModel = (a: HarnessModelRef | null | undefined, b: HarnessModelRef | null | undefined) => !!a && !!b && a.provider === b.provider && a.id === b.id;

function modelInfo(models: HarnessModelOption[] | null, model: HarnessModelRef | null | undefined): HarnessModelOption | undefined {
	return model && models ? sameModelOn(models, model) : undefined;
}

interface HarnessSettingsChipProps {
	mode?: Dev3Mode;
	modeLocked?: boolean;
	onMode: (mode: Dev3Mode) => Promise<void>;
	account: { id: string; label: string | null; email: string | null; status?: HarnessAccountStatus; signIns?: HarnessSignInKind[] } | null;
	/** Null while the conversation's account cannot run a turn: the panel then offers only another account. */
	choice: HarnessComposerChoice | null;
	/** Every dev3 harness account; a signed-in one can be switched to. */
	accounts: readonly HarnessComposerAccount[];
	/** Moves the conversation to another account; resolves with what had to change, rejects with nothing changed. */
	onAccount: (accountId: string) => Promise<AccountSwitchPlan>;
	models: HarnessModelOption[] | null;
	modelsFailed: boolean;
	/** A turn runs: a change applies from the next message. */
	running: boolean;
	disabled: boolean;
	/** Each open lists the models again. */
	onOpen: () => void;
	onModel: (model: HarnessModelRef | null) => void;
	onThinkingLevel: (level: HarnessThinkingLevel | null) => void;
	/** The token limits in force; without them, or without `onContextBudget`, the row that edits them is absent. */
	contextBudgets?: HarnessContextBudgets;
	/** What the context holds now; null when not known. */
	contextTokens?: number | null;
	onContextBudget?: SaveContextLimits;
	open: SettingsChipOpen | null;
	triggerClassName?: string;
}

/**
 * The composer's settings control (H8 item 5): the chip names the model and its effort; its popover holds the model,
 * the effort slider, the conversation's account (switchable, `chat-account-switch` decision), the permissions and the chat's
 * text size. The usage has its own meter.
 */
function HarnessSettingsChip({ mode, modeLocked, onMode, account, choice, accounts, onAccount, models, modelsFailed, running, disabled, onOpen, onModel, onThinkingLevel, contextBudgets, contextTokens = null, onContextBudget, open, triggerClassName = "" }: HarnessSettingsChipProps) {
	const t = useT();
	const [view, setView] = useState<"main" | "model" | "context">("main");
	/** What the next open shows, set by a command; a plain click opens the main view. */
	const pendingRef = useRef<Omit<SettingsChipOpen, "n"> | null>(null);
	const effortRef = useRef<HTMLDivElement>(null);
	const panelId = useId();
	const focusOn = (target: SettingsChipOpen["focus"]) => requestAnimationFrame(() => (target === "effort" ? effortRef.current : null)?.focus());
	/** The limits were asked for: focus moves to them once they render, which can wait for the model list. */
	const limitsAsked = useRef(false);
	/** How many times it opened: the MCP row counts the servers again. */
	const [opens, setOpens] = useState(0);
	/** What the last account switch had to change, said until the panel closes or another switch. */
	const [switched, setSwitched] = useState<{ plan: AccountSwitchPlan; label: string; dropped: string | null } | null>(null);
	const [switching, setSwitching] = useState(false);
	// A settings panel, not a menu: its buttons drill in, go back or set a value, and the panel stays open.
	const { triggerRef, panelRef } = usePopover({
		haspopup: "dialog",
		onOpen: () => {
			const pending = pendingRef.current;
			pendingRef.current = null;
			setView(pending?.view ?? "main");
			setSwitched(null);
			setOpens((count) => count + 1);
			onOpen();
			limitsAsked.current = pending?.view === "context";
			if (!limitsAsked.current) focusOn(pending?.focus);
		},
	});

	// Opens on a new command only: a chip that mounts again later must not pop its panel open by itself.
	const seenOpen = useRef(open?.n);
	useEffect(() => {
		if (!open || open.n === seenOpen.current) return;
		seenOpen.current = open.n;
		if (triggerRef.current?.getAttribute("aria-expanded") === "true") {
			setView(open.view);
			limitsAsked.current = open.view === "context";
			if (!limitsAsked.current) focusOn(open.focus);
		} else {
			pendingRef.current = { view: open.view, focus: open.focus };
			triggerRef.current?.click();
		}
	}, [open?.n]);
	// The kit caps the panel at the height it measured when placing it: anything that grows the content places it again.
	useEffect(() => overlayKit().scheduleReposition(), [view, models, choice, running, mode, modeLocked, switched]);

	const picked = modelInfo(models, choice?.model);
	const next = nextModelOf(choice, models);
	const mustPick = mustPickModel(choice, models);
	const modelName = !choice
		? t("harness.accountChoose")
		: choice.model
			? (picked?.name ?? `${choice.model.provider}/${choice.model.id}`)
			: next
				? t("harness.modelDefaultNamed", { model: next.name || `${next.provider}/${next.id}` })
				: t(mustPick ? "harness.modelChoose" : "harness.modelDefault");
	const levels = next?.thinkingLevels ?? [];
	// Only a level the model has: a saved one it lacks runs as its default.
	const effortLevel = choice?.thinkingLevel && levels.includes(choice.thinkingLevel) ? choice.thinkingLevel : null;
	const effort = effortLevel ? t(effortLabelKey(effortLevel)) : null;
	const chipLabel = effort ? t("harness.settingsLabelEffort", { model: modelName, effort }) : t("harness.settingsLabel", { model: modelName });

	// Every account, a signed-out one shown but not pickable; a current one gone from the list gets a row of its own.
	const accountRows = accounts;
	const currentListed = account ? accountRows.some((entry) => entry.id === account.id) : true;
	const switchTo = async (target: HarnessComposerAccount) => {
		if (switching || target.id === account?.id || !target.signedIn) return;
		setSwitching(true);
		try {
			const plan = await onAccount(target.id);
			// Named from the list of the account it left: the new one may not list the dropped model at all.
			setSwitched({ plan, label: target.label, dropped: plan.droppedModel ? modelLabel(plan.droppedModel) : null });
		} catch {
			// The composer names the failure under the box; nothing changed.
			setSwitched(null);
		} finally {
			setSwitching(false);
		}
	};
	const moveFocus = (e: KeyboardEvent<HTMLDivElement>) => {
		const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
		if (!step) return;
		e.preventDefault();
		e.stopPropagation();
		// Arrows only move: a switch lists another account's models, so it waits for Space or Enter.
		const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')];
		radios[(radios.indexOf(document.activeElement as HTMLButtonElement) + step + radios.length) % radios.length]?.focus();
	};
	const modelLabel = (model: HarnessModelRef | HarnessModelOption | null | undefined) =>
		model ? (modelInfo(models, model)?.name || ("name" in model && model.name) || `${model.provider}/${model.id}`) : t("harness.modelDefault");
	// The newest model of each GPT class the account lists, else the first few in its order; the current model always
	// shows, after them when it is not one of them, so a pick never reorders the rows. A current model the list lacks
	// (still loading, failed, or gone) keeps its own row, so the setting never vanishes.
	const shortlist: ShortlistRow[] = (() => {
		if (!choice) return [];
		const row = (option: HarnessModelOption): ShortlistRow => ({
			key: `${option.provider}/${option.id}`,
			label: sameModel(option, next) && !choice?.model ? modelName : option.name || `${option.provider}/${option.id}`,
			contextWindow: option.contextWindow,
			checked: sameModel(option, next),
			pick: { provider: option.provider, id: option.id },
		});
		const listed = models ?? [];
		const classes = newestPerGptClass(listed);
		const quick = (classes.length ? classes : listed.slice(0, SHORTLIST_SIZE)).map(row);
		if (mustPick || quick.some((r) => r.checked)) return quick;
		const current = listed.find((option) => sameModel(option, next));
		const currentRow: ShortlistRow = current ? row(current) : { key: "current", label: modelName, contextWindow: undefined, checked: true, pick: null };
		return classes.length ? [...quick, currentRow] : [...quick.slice(0, SHORTLIST_SIZE - 1), currentRow];
	})();
	const hiddenModels = models ? models.length - shortlist.filter((r) => r.pick).length : 0;
	const moveRadio = (e: KeyboardEvent<HTMLDivElement>) => {
		const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
		if (!step) return;
		// The kit's panel steps focus on Up/Down too: run first (capture) and keep the key from it (review 2678 S1).
		e.preventDefault();
		e.stopPropagation();
		const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
		const target = radios[(radios.indexOf(document.activeElement as HTMLElement) + step + radios.length) % radios.length];
		target?.focus();
		target?.click();
	};

	// Focus returns to the control that opened the list: the picked row may not exist yet, or may be gone (review 2719 B1).
	const backToMain = (row: "model" | "context") => {
		setView("main");
		requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>(`[data-settings-row="${row}"]`)?.focus());
	};
	/**
	 * A view behind a row: Escape goes back to the settings, as Back does; capture runs before the kit's close. Focusable,
	 * because WebKit focuses no clicked button: focus would leave the view, and Escape with it.
	 */
	const drillIn = (row: "model" | "context", content: ReactNode) => (
		<div
			tabIndex={-1}
			className="outline-none"
			onKeyDownCapture={(e) => {
				if (e.key !== "Escape") return;
				e.preventDefault();
				e.stopPropagation();
				backToMain(row);
			}}
		>
			<button type="button" data-popover-keep-open onClick={() => backToMain(row)} className={POPOVER_TOUCH_TARGET} data-testid="harness-settings-back">
				<span aria-hidden>‹</span> {t("harness.settingsBack")}
			</button>
			{content}
		</div>
	);
	const limitsModel = next?.context && contextBudgets && onContextBudget ? { ...next, context: next.context } : null;
	const openLimits = () => {
		limitsAsked.current = true;
		setView("context");
	};
	const limitsShown = view === "context" && limitsModel !== null;
	useEffect(() => {
		if (!limitsShown || !limitsAsked.current) return;
		limitsAsked.current = false;
		panelRef.current?.querySelector<HTMLElement>('[data-testid="harness-settings-back"]')?.focus();
	}, [limitsShown, opens]);

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				disabled={disabled}
				aria-label={chipLabel}
				aria-controls={panelId}
				data-popover-edge="[data-composer-card]"
				className={`flex min-w-0 max-w-[18rem] items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${triggerClassName}`}
				data-testid="harness-settings-chip"
			>
				<span className="truncate text-fg">{modelName}</span>
				{/* On a phone the model's name gets the room; the effort stays in the button's name and its panel. */}
				{effort && <span className="shrink-0 text-fg-2 [@container(max-width:28rem)]:hidden">· {effort}</span>}
				<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3 shrink-0 text-fg-2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M6 3.5 10.5 8 6 12.5" />
				</svg>
			</button>
			<div ref={panelRef} id={panelId} role="dialog" aria-label={t("harness.settings")} className="popover w-[22.5rem]" data-testid="harness-settings">
				{view === "context" && limitsModel && contextBudgets && onContextBudget ? (
					drillIn("context", <HarnessContextLimits budgets={contextBudgets} model={limitsModel} contextTokens={contextTokens} running={running} onSave={onContextBudget} />)
				) : view === "model" ? (
					drillIn(
						"model",
						<HarnessModelList
							model={picked ? { provider: picked.provider, id: picked.id } : (choice?.model ?? null)}
							models={models}
							failed={modelsFailed}
							onChange={(model) => {
								onModel(model);
								backToMain("model");
							}}
							onCancel={() => backToMain("model")}
						/>,
					)
				) : (
					<div className="flex flex-col">
						{choice && (
							<>
						<div className="popover-title" id={`${panelId}-model`}>{t("harness.model")}</div>
						<div role="radiogroup" aria-labelledby={`${panelId}-model`} onKeyDownCapture={moveRadio} data-testid="harness-model-shortlist">
							{shortlist.map((row, index) => (
								<button
									key={row.key}
									type="button"
									role="radio"
									aria-checked={row.checked}
									tabIndex={row.checked || (mustPick && index === 0) ? 0 : -1}
									data-popover-keep-open
									onClick={() => !row.checked && row.pick && onModel(row.pick)}
									className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`}
								>
									<span className={`min-w-0 truncate ${row.checked ? "font-medium text-fg" : "text-fg-2"}`}>{row.label}</span>
									<span className="ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-2">
										{row.contextWindow ? t("harness.modelWindow", { tokens: formatTokens(row.contextWindow) }) : null}
										<HarnessIcon name="check-check" className={`size-3 shrink-0 text-accent ${row.checked ? "" : "invisible"}`} />
									</span>
								</button>
							))}
						</div>
						{!models && (
							<p className="px-2.5 pb-1 pt-0.5 text-xs text-fg-2" data-testid="harness-models-status">
								{t(modelsFailed ? "harness.modelsFailed" : "harness.modelsLoading")}
							</p>
						)}
						<button type="button" data-popover-keep-open data-settings-row="model" onClick={() => setView("model")} className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`} data-testid="harness-settings-model">
							<span className="text-fg-2">{t("harness.moreModels")}</span>
							<span className="ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-2">
								{models && hiddenModels > 0 ? models.length : null}
								<span aria-hidden className="w-3 text-center">›</span>
							</span>
						</button>
						{next && levels.length > 1 && (
							<>
								<hr />
								<EffortSlider levels={levels} value={effortLevel} fallback={defaultEffortOf(next, choice?.effortDefaults)} onChange={(level) => onThinkingLevel(level)} titleId={`${panelId}-effort`} sliderRef={effortRef} />
							</>
						)}
						{next && levels.length <= 1 && (
							<div ref={effortRef} tabIndex={-1} className="px-2.5 pb-1 pt-2 text-xs text-fg-2 outline-none" data-testid="harness-effort-none">
								{t("harness.effortNone")}
							</div>
						)}
						{limitsModel && contextBudgets && (
							<>
								<hr />
								<button type="button" data-popover-keep-open data-settings-row="context" onClick={openLimits} className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`} data-testid="harness-settings-context">
									<span className="shrink-0 text-fg">{t("harness.limits")}</span>
									<span className="ms-auto flex min-w-0 items-center gap-2 text-xs tabular-nums text-fg-2">
										<span className="min-w-0 truncate">
											{contextBudgets.chat ? t("harness.limitsRowOwn", { limits: contextLimitsSummary(t, contextBudgets, limitsModel.context) }) : contextLimitsSummary(t, contextBudgets, limitsModel.context)}
										</span>
										<span aria-hidden className="w-3 shrink-0 text-center">›</span>
									</span>
								</button>
							</>
						)}
							</>
						)}
						{running && <p className="px-2.5 pb-1 text-xs leading-normal text-fg-2 text-pretty">{t("harness.settingsNextMessage")}</p>}
						{(accountRows.length > 0 || account?.label != null) && (
							<>
								{choice && <hr />}
								<div className="popover-title" id={`${panelId}-account`}>{t("harness.account")}</div>
								<div role="radiogroup" aria-labelledby={`${panelId}-account`} aria-busy={switching} onKeyDownCapture={moveFocus} data-testid="harness-account-list">
									{!currentListed && account?.label != null && (
										<button type="button" role="radio" aria-checked tabIndex={0} aria-disabled={account.status !== "ready" || undefined} data-popover-keep-open className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`}>
											<span className="streamer-private min-w-0 truncate font-medium text-fg">
												<HarnessAccountName t={t} label={account.label} email={account.email} signIns={account.signIns} />
											</span>
											<span className="ms-auto flex shrink-0 items-center gap-2 text-xs text-fg-2">
												{account.status === "removed" && t("harness.accountRowRemoved")}
												{account.status === "not-harness" && t("harness.accountRowForeign")}
												{account.status === "signed-out" && t("harness.accountRowSignedOut")}
												<HarnessIcon name="check-check" className="size-3 shrink-0 text-accent" />
											</span>
										</button>
									)}
									{accountRows.map((entry) => {
										const checked = entry.id === account?.id;
										const usable = entry.signedIn;
										const firstUsable = accountRows.find((row) => row.signedIn);
										return (
											<button
												key={entry.id}
												type="button"
												role="radio"
												aria-checked={checked}
												tabIndex={checked || (!account && entry === firstUsable) ? 0 : -1}
												disabled={!usable}
												aria-disabled={switching || undefined}
												data-popover-keep-open
												onClick={() => void switchTo(entry)}
												className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`}
												data-testid="harness-account-row"
											>
												<span className={`streamer-private min-w-0 truncate ${checked ? "font-medium text-fg" : "text-fg-2"}`}>
													<HarnessAccountName t={t} label={entry.label} email={entry.email} signIns={entry.signIns} />
												</span>
												<span className="ms-auto flex shrink-0 items-center gap-2 text-xs text-fg-2">
													{!usable && t("harness.accountRowSignedOut")}
													<HarnessIcon name="check-check" className={`size-3 shrink-0 text-accent ${checked ? "" : "invisible"}`} />
												</span>
											</button>
										);
									})}
								</div>
								{switched && (
									<div role="status" className="flex flex-col gap-0.5 px-2.5 pb-1.5 pt-0.5 text-xs text-fg-2 text-pretty" data-testid="harness-account-switched">
										{switched.plan.droppedModel && (
											<p>
												{withPrivateAccount(
													t("harness.accountModelDropped", {
														model: switched.dropped ?? "",
														account: ACCOUNT_SLOT,
														fallback: switched.plan.runs ? modelLabel(switched.plan.runs) : t("harness.modelDefault"),
													}),
													switched.label,
												)}
											</p>
										)}
										{switched.plan.effort && (
											<p>
												{switched.plan.effort.to
													? t("harness.accountEffortClamped", { from: t(effortLabelKey(switched.plan.effort.from)), to: t(effortLabelKey(switched.plan.effort.to)) })
													: t("harness.accountEffortNone", { from: t(effortLabelKey(switched.plan.effort.from)) })}
											</p>
										)}
										{!switched.plan.droppedModel && !switched.plan.effort && <p>{withPrivateAccount(t("harness.accountSwitched", { account: ACCOUNT_SLOT }), switched.label)}</p>}
									</div>
								)}
							</>
						)}
						{mode && <>
							<hr />
							<HarnessPermissions mode={mode} locked={modeLocked} onMode={onMode} />
						</>}
						<hr />
					<McpSettingsRow opens={opens} />
					{/* How this device shows every dev3 chat, not a setting of the task: last, and it applies at once. */}
						<hr />
						<ChatTextSizeControl />
					</div>
				)}
			</div>
		</>
	);
}

export default HarnessSettingsChip;
