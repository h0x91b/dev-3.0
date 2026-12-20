import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { HarnessComposerChoice, HarnessModelOption, HarnessModelRef, HarnessThinkingLevel } from "../../shared/harness-conversation";
import type { HarnessSignInKind } from "../../shared/harness-accounts";
import { useT } from "../i18n";
import { overlayKit, usePopover } from "../ui-kit/usePopover";
import { effortLabelKey } from "./effort-labels";
import HarnessAccountName from "./HarnessAccountName";
import HarnessModelList from "./HarnessModelList";
import { TOUCH_TARGET } from "./touch-target";

/** What a `/model` or `/thinking` asks the chip to open on; `n` changes on every ask. */
export interface SettingsChipOpen {
	view: "main" | "model";
	focus?: "effort";
	n: number;
}

const sameModel = (a: HarnessModelRef | null | undefined, b: HarnessModelRef | null | undefined) => !!a && !!b && a.provider === b.provider && a.id === b.id;

function modelInfo(models: HarnessModelOption[] | null, model: HarnessModelRef | null | undefined): HarnessModelOption | undefined {
	return model ? models?.find((option) => sameModel(option, model)) : undefined;
}

interface HarnessSettingsChipProps {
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
 * the effort and the task's account (read-only: it is fixed at launch). The usage has its own meter.
 */
function HarnessSettingsChip({ account, choice, models, modelsFailed, running, disabled, onOpen, onModel, onThinkingLevel, open, triggerClassName = "" }: HarnessSettingsChipProps) {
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
	useEffect(() => overlayKit().scheduleReposition(), [view, models, choice, running]);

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
	// A saved level this model lacks checks nothing; Default then keeps the group reachable by Tab.
	const reachable = efforts.includes(choice.thinkingLevel) ? choice.thinkingLevel : null;
	const moveEffort = (e: KeyboardEvent<HTMLDivElement>) => {
		const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
		if (!step) return;
		// The kit's panel steps focus on Up/Down too: run first (capture) and keep the key from it (review 2678 S1).
		e.preventDefault();
		e.stopPropagation();
		const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
		const next = radios[(radios.indexOf(document.activeElement as HTMLElement) + step + radios.length) % radios.length];
		next?.focus();
		next?.click();
	};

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
			<div ref={panelRef} id={panelId} role="dialog" aria-label={t("harness.settings")} className="popover w-[20rem] max-w-[calc(100vw-1.5rem)]" data-testid="harness-settings">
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
					<div className="flex flex-col gap-2">
						<button type="button" data-popover-keep-open data-settings-model onClick={() => setView("model")} data-testid="harness-settings-model">
							<span className="shrink-0 text-fg-muted">{t("harness.model")}</span>
							<span className="ms-auto min-w-0 truncate">{modelName}</span>
							<span aria-hidden className="text-fg-muted">›</span>
						</button>
						{levels.length > 1 && (
							<div className="flex flex-col gap-1 px-2.5">
								<span id={`${panelId}-effort`} className="text-xs text-fg-muted">
									{t("harness.effort")}
								</span>
								<div ref={effortRef} role="radiogroup" aria-labelledby={`${panelId}-effort`} onKeyDownCapture={moveEffort} className="flex flex-wrap gap-1" data-testid="harness-effort">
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
												className={`!w-auto gap-1 px-2 py-1 text-xs ${TOUCH_TARGET} ${checked ? "font-medium text-fg" : "text-fg-2"}`}
											>
												{checked && <span aria-hidden>✓</span>}
												{t(effortLabelKey(level))}
											</button>
										);
									})}
								</div>
							</div>
						)}
						{next && levels.length <= 1 && (
							<div ref={effortRef} tabIndex={-1} className="px-2.5 text-xs text-fg-muted outline-none" data-testid="harness-effort-none">
								{t("harness.effortNone")}
							</div>
						)}
						{account?.label != null && (
							<div className="flex min-w-0 items-baseline gap-2 px-2.5 text-xs" data-testid="harness-account">
								<span className="shrink-0 text-fg-muted">{t("harness.account")}</span>
								<span className="streamer-private ms-auto min-w-0 truncate text-fg-2">
									<HarnessAccountName t={t} label={account.label} email={account.email} signIns={account.signIns} />
								</span>
							</div>
						)}
						{running && <p className="px-2.5 text-xs text-fg-muted text-pretty">{t("harness.settingsNextMessage")}</p>}
					</div>
				)}
			</div>
		</>
	);
}

export default HarnessSettingsChip;
