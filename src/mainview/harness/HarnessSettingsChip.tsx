import type { Dev3Mode } from "../../shared/dev3-agent";
import { HarnessPermissions } from "./HarnessPermissions";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { HarnessComposerChoice, HarnessModelOption, HarnessModelRef, HarnessThinkingLevel } from "../../shared/harness-conversation";
import type { HarnessSignInKind } from "../../shared/harness-accounts";
import { useT } from "../i18n";
import { overlayKit, usePopover } from "../ui-kit/usePopover";
import { formatTokens } from "./composer-commands";
import { effortColumns, labelFit } from "./effort-columns";
import { effortLabelKey } from "./effort-labels";
import HarnessAccountName from "./HarnessAccountName";
import HarnessModelList from "./HarnessModelList";
import { POPOVER_TOUCH_TARGET } from "./touch-target";
import { ChatTextSizeControl } from "./ChatTextSizeControl";
import { HarnessIcon } from "./HarnessIcon";
import { newestPerGptClass } from "./model-quick-list";

/** What a `/model` or `/thinking` asks the chip to open on; `n` changes on every ask. */
export interface SettingsChipOpen {
	view: "main" | "model";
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


const sameModel = (a: HarnessModelRef | null | undefined, b: HarnessModelRef | null | undefined) => !!a && !!b && a.provider === b.provider && a.id === b.id;

function modelInfo(models: HarnessModelOption[] | null, model: HarnessModelRef | null | undefined): HarnessModelOption | undefined {
	return model ? models?.find((option) => sameModel(option, model)) : undefined;
}

interface HarnessSettingsChipProps {
	mode?: Dev3Mode;
	modeLocked?: boolean;
	onMode: (mode: Dev3Mode) => Promise<void>;
	account: { label: string | null; email: string | null; signIns?: HarnessSignInKind[] } | null;
	choice: HarnessComposerChoice;
	models: HarnessModelOption[] | null;
	modelsFailed: boolean;
	/** A turn runs: a change applies from the next message. */
	running: boolean;
	disabled: boolean;
	/** Each open lists the models again. */
	onOpen: () => void;
	onModel: (model: HarnessModelRef | null) => void;
	onThinkingLevel: (level: HarnessThinkingLevel | null) => void;
	open: SettingsChipOpen | null;
	triggerClassName?: string;
}

/**
 * The composer's settings control (H8 item 5): the chip names the model and its effort; its popover holds the model,
 * the effort, the task's account (read-only: it is fixed at launch) and the permissions and text size. The usage has its own meter.
 */
function HarnessSettingsChip({ mode, modeLocked, onMode, account, choice, models, modelsFailed, running, disabled, onOpen, onModel, onThinkingLevel, open, triggerClassName = "" }: HarnessSettingsChipProps) {
	const t = useT();
	const [view, setView] = useState<"main" | "model">("main");
	/** What the next open shows, set by a command; a plain click opens the main view. */
	const pendingRef = useRef<Omit<SettingsChipOpen, "n"> | null>(null);
	const effortRef = useRef<HTMLDivElement>(null);
	const panelId = useId();
	const focusOn = (target: SettingsChipOpen["focus"]) =>
		requestAnimationFrame(() => (target === "effort" ? (effortRef.current?.querySelector<HTMLElement>('[tabindex="0"]') ?? effortRef.current) : null)?.focus());
	// A settings panel, not a menu: its buttons drill in, go back or set a value, and the panel stays open.
	const { triggerRef, panelRef } = usePopover({
		haspopup: "dialog",
		onOpen: () => {
			const pending = pendingRef.current;
			pendingRef.current = null;
			setView(pending?.view ?? "main");
			onOpen();
			focusOn(pending?.focus);
		},
	});

	// Opens on a new command only: a chip that mounts again later must not pop its panel open by itself.
	const seenOpen = useRef(open?.n);
	useEffect(() => {
		if (!open || open.n === seenOpen.current) return;
		seenOpen.current = open.n;
		if (triggerRef.current?.getAttribute("aria-expanded") === "true") {
			setView(open.view);
			focusOn(open.focus);
		} else {
			pendingRef.current = { view: open.view, focus: open.focus };
			triggerRef.current?.click();
		}
	}, [open?.n]);
	// The kit caps the panel at the height it measured when placing it: anything that grows the content places it again.
	useEffect(() => overlayKit().scheduleReposition(), [view, models, choice, running, mode, modeLocked]);

	const picked = modelInfo(models, choice.model);
	// The model the next turn runs: the pick, else the launch default, which `listHarnessModels` puts first.
	const next = choice.model ? picked : models?.[0];
	const modelName = choice.model
		? (picked?.name ?? `${choice.model.provider}/${choice.model.id}`)
		: next
			? t("harness.modelDefaultNamed", { model: next.name || `${next.provider}/${next.id}` })
			: t("harness.modelDefault");
	const levels = next?.thinkingLevels ?? [];
	// Only a level the model has: a saved one it lacks runs as its default.
	const effort = choice.thinkingLevel && levels.includes(choice.thinkingLevel) ? t(effortLabelKey(choice.thinkingLevel)) : null;
	const chipLabel = effort ? t("harness.settingsLabelEffort", { model: modelName, effort }) : t("harness.settingsLabel", { model: modelName });

	const efforts: (HarnessThinkingLevel | null)[] = [null, ...levels];
	const effortLabels = efforts.map((level) => t(effortLabelKey(level)));
	const [effortGrid, setEffortGrid] = useState<HTMLDivElement | null>(null);
	const [columns, setColumns] = useState(() => effortColumns(efforts.length, () => true));
	// Columns follow what the labels need in this locale and panel width: ru "По умолчанию" never fits four across.
	const labelsKey = effortLabels.join("\n");
	useLayoutEffect(() => {
		const fit = () => setColumns(effortColumns(efforts.length, effortGrid ? labelFit(effortGrid, effortLabels) : () => true));
		fit();
		if (!effortGrid) return;
		const observer = new ResizeObserver(fit);
		observer.observe(effortGrid);
		return () => observer.disconnect();
	}, [effortGrid, labelsKey]);
	// A saved level this model lacks checks nothing; Default then keeps the group reachable by Tab.
	const reachable = efforts.includes(choice.thinkingLevel) ? choice.thinkingLevel : null;
	// The newest model of each GPT class the account lists, else the first few in its order; the current model always
	// shows, after them when it is not one of them, so a pick never reorders the rows. A current model the list lacks
	// (still loading, failed, or gone) keeps its own row, so the setting never vanishes.
	const shortlist: ShortlistRow[] = (() => {
		const row = (option: HarnessModelOption): ShortlistRow => ({
			key: `${option.provider}/${option.id}`,
			label: sameModel(option, next) && !choice.model ? modelName : option.name || `${option.provider}/${option.id}`,
			contextWindow: option.contextWindow,
			checked: sameModel(option, next),
			pick: { provider: option.provider, id: option.id },
		});
		const listed = models ?? [];
		const classes = newestPerGptClass(listed);
		const quick = (classes.length ? classes : listed.slice(0, SHORTLIST_SIZE)).map(row);
		if (quick.some((r) => r.checked)) return quick;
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
	const backToMain = () => {
		setView("main");
		requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>("[data-settings-model]")?.focus());
	};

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
				{effort && <span className="shrink-0 text-fg-2">· {effort}</span>}
				<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3 shrink-0 text-fg-2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M6 3.5 10.5 8 6 12.5" />
				</svg>
			</button>
			<div ref={panelRef} id={panelId} role="dialog" aria-label={t("harness.settings")} className="popover w-[22.5rem]" data-testid="harness-settings">
				{view === "model" ? (
					// Escape in the list goes back to the settings, as Back does; capture runs before the kit's close.
					<div
						onKeyDownCapture={(e) => {
							if (e.key !== "Escape") return;
							e.preventDefault();
							e.stopPropagation();
							backToMain();
						}}
					>
						<button type="button" data-popover-keep-open onClick={backToMain} data-testid="harness-settings-back">
							<span aria-hidden>‹</span> {t("harness.settingsBack")}
						</button>
						<HarnessModelList
							model={choice.model}
							models={models}
							failed={modelsFailed}
							onChange={(model) => {
								onModel(model);
								backToMain();
							}}
							onCancel={backToMain}
						/>
					</div>
				) : (
					<div className="flex flex-col">
						<div className="popover-title" id={`${panelId}-model`}>{t("harness.model")}</div>
						<div role="radiogroup" aria-labelledby={`${panelId}-model`} onKeyDownCapture={moveRadio} data-testid="harness-model-shortlist">
							{shortlist.map((row) => (
								<button
									key={row.key}
									type="button"
									role="radio"
									aria-checked={row.checked}
									tabIndex={row.checked ? 0 : -1}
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
						<button type="button" data-popover-keep-open data-settings-model onClick={() => setView("model")} className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`} data-testid="harness-settings-model">
							<span className="text-fg-2">{t("harness.moreModels")}</span>
							<span className="ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-fg-2">
								{models && hiddenModels > 0 ? models.length : null}
								<span aria-hidden className="w-3 text-center">›</span>
							</span>
						</button>
						{next && levels.length > 1 && (
							<>
								<hr />
								<div className="popover-title" id={`${panelId}-effort`}>{t("harness.effort")}</div>
								<div
									ref={(grid) => {
										effortRef.current = grid;
										setEffortGrid(grid);
									}}
									role="radiogroup"
									aria-labelledby={`${panelId}-effort`}
									onKeyDownCapture={moveRadio}
									className="mx-1.5 mb-1.5 grid gap-1"
									style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
									data-testid="harness-effort"
								>
									{efforts.map((level) => {
										const checked = choice.thinkingLevel === level;
										return (
											<button
												key={level ?? "default"}
												type="button"
												role="radio"
												data-popover-keep-open
												aria-checked={checked}
												tabIndex={level === reachable ? 0 : -1}
												onClick={() => !checked && onThinkingLevel(level)}
												className={`!min-h-[32px] !justify-center !rounded-lg !border !border-solid !px-1 !py-1 !text-xs whitespace-nowrap ${POPOVER_TOUCH_TARGET} ${checked ? "!border-accent/60 !bg-accent/15 font-medium !text-accent" : "!border-edge text-fg hover:!border-edge-active hover:!bg-overlay-hover hover:!text-fg"}`}
											>
												{t(effortLabelKey(level))}
											</button>
										);
									})}
								</div>
							</>
						)}
						{next && levels.length <= 1 && (
							<div ref={effortRef} tabIndex={-1} className="px-2.5 pb-1 pt-2 text-xs text-fg-2 outline-none" data-testid="harness-effort-none">
								{t("harness.effortNone")}
							</div>
						)}
						{account?.label != null && (
							<>
								<hr />
								<div className="popover-title">{t("harness.account")}</div>
								<div className="flex min-w-0 items-baseline gap-2 px-2.5 pb-1.5 text-sm" data-testid="harness-account">
									<span className="streamer-private min-w-0 truncate text-fg">
										<HarnessAccountName t={t} label={account.label} email={account.email} signIns={account.signIns} />
									</span>
									<span className="ms-auto shrink-0 text-xs text-fg-2">{t("harness.accountFixed")}</span>
								</div>
							</>
						)}
						{running && <p className="border-t border-edge px-2.5 pb-1 pt-2 text-xs text-fg-2 text-pretty">{t("harness.settingsNextMessage")}</p>}
						{mode && <>
							<hr />
							<HarnessPermissions mode={mode} locked={modeLocked} onMode={onMode} />
						</>}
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
