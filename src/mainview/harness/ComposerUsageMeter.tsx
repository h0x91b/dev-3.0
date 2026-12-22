import { useEffect, useId, useRef } from "react";
import type { HarnessModelOption, HarnessUsage, HarnessUsageLimits } from "../../shared/harness-conversation";
import { type TFunction, useT } from "../i18n";
import { overlayKit, usePopover } from "../ui-kit/usePopover";
import { formatTokens, formatUsd } from "./composer-commands";
import { TOUCH_TARGET } from "./touch-target";

/** At this share used, the meter turns red. */
const CONTEXT_DANGER_PERCENT = 90;

/** What the meters need of the model the next turn runs. */
export type MeterModel = Pick<HarnessModelOption, "contextWindow" | "limits">;

/**
 * The token points of a model on dev3's own window (GPT-6.3 Astra on ChatGPT), null for any other: what the last turn
 * recorded on this window, else what its next turn resolves to. A record names no point where pi's own settings do.
 */
function limitsOn(usage: HarnessUsage | null, model: MeterModel | undefined): HarnessUsageLimits | null {
	if (!model?.limits) return null;
	const ran = usage?.limits;
	return ran && ran.window === model.contextWindow && ran.compactAt !== null ? ran : model.limits;
}

/** What the progress is measured against: the compaction point where one is known, else the window. */
function fullAt(usage: HarnessUsage | null, model: MeterModel | undefined): { tokens: number; compaction: boolean } | null {
	const compactAt = limitsOn(usage, model)?.compactAt;
	if (compactAt) return { tokens: compactAt, compaction: true };
	return model?.contextWindow ? { tokens: model.contextWindow, compaction: false } : null;
}

/**
 * What the context holds now: the newest reply's measure, less what the agent's edits committed since took out.
 * Only the reply's figure is measured; after an edit it is an estimate until the next reply measures again.
 */
export function liveContext(usage: HarnessUsage | null): { tokens: number; estimated: boolean } | null {
	if (!usage || usage.contextTokens === null) return null;
	return { tokens: Math.max(0, usage.contextTokens - usage.contextFreed), estimated: usage.contextFreed > 0 };
}

/** The share used, of the way to compaction where that point is known, else of the window. */
export function contextPercent(usage: HarnessUsage | null, model: MeterModel | undefined): number | null {
	const context = liveContext(usage);
	const full = fullAt(usage, model);
	if (!context || !full) return null;
	return Math.min(100, Math.round((context.tokens / full.tokens) * 100));
}

/** An estimate reads "~", as every rough count in the harness does. */
const approx = (estimated: boolean, value: string) => (estimated ? `~${value}` : value);

/** The "Context" row of the usage panels: used, of what, and what is left, or that it is not known yet. */
export function contextSummary(t: TFunction, usage: HarnessUsage, model: MeterModel | undefined): string {
	const context = liveContext(usage);
	if (!context) return t("harness.sessionContextUnknown");
	const percent = contextPercent(usage, model);
	const full = fullAt(usage, model);
	const used = approx(context.estimated, formatTokens(context.tokens));
	if (!full || percent === null) return used;
	const values = { used, window: formatTokens(full.tokens), percent: approx(context.estimated, String(100 - percent)) };
	return t(full.compaction ? "harness.sessionContextToCompaction" : "harness.sessionContextOf", values);
}

/**
 * Where the meter's share of the row is too narrow for the whole line, these words leave the screen but stay in the
 * button's name, so its name always holds what it shows (WCAG 2.5.3). Written out whole, or Tailwind never generates them.
 */
const NARROW_SR = "sr-only whitespace-nowrap [@container(min-width:19.5rem)]:not-sr-only [@container(min-width:19.5rem)]:!whitespace-nowrap";
const WIDE_ONLY = "hidden [@container(min-width:19.5rem)]:inline";
/** The share left: beside the pie wherever it fits; the pie alone in the tightest row, never words over the next button. */
const ROOMY_SR = "sr-only whitespace-nowrap [@container(min-width:8.5rem)]:not-sr-only [@container(min-width:8.5rem)]:!whitespace-nowrap";

/** Session totals can pass a billion tokens: the panel reads "11.8B" there instead of "11762.4M". */
const usageTokens = (count: number) => (count >= 999_950_000 ? `${(count / 1_000_000_000).toFixed(1)}B` : formatTokens(count));

const totalTokens = (usage: HarnessUsage) => usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite;

/**
 * What fills the window, growing from empty like the panel's gauge; the words beside it say what is left.
 * A dashed outline is an amount not known yet.
 */
function ContextPie({ percent, danger }: { percent: number | null; danger: boolean }) {
	if (percent === null) {
		return (
			<svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 shrink-0" data-ring="unknown">
				<circle cx="8" cy="8" r="6" fill="none" strokeWidth="1.5" strokeDasharray="2 2.71" className="stroke-fg-muted" />
			</svg>
		);
	}
	// A stroke as wide as the diameter fills a sector from the centre. pathLength lets the dash animate in percent.
	const tone = danger ? "stroke-danger" : "stroke-accent";
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 shrink-0 -rotate-90" fill="none">
			<circle cx="8" cy="8" r="6.7" strokeWidth="1.5" className={tone} />
			<circle
				cx="8"
				cy="8"
				r="3.35"
				strokeWidth="6.7"
				pathLength="100"
				strokeDasharray={`${percent} 100`}
				className={`motion-safe:transition-[stroke-dasharray] duration-300 ${tone}`}
				data-used={percent}
			/>
		</svg>
	);
}

/** "{percent}%[ context] left": the bracketed words show only where the full line fits, and are always read out. */
function LeftWords({ text }: { text: string }) {
	const [before, inner = "", after = ""] = text.split(/\[(.*?)\]/);
	return (
		<>
			{before}
			{inner && <span className={NARROW_SR}>{inner}</span>}
			{after}
		</>
	);
}

/** A dot between the meter's figures where they show; a comma for a screen reader always. */
function Separator() {
	return (
		<>
			<span aria-hidden className={`${WIDE_ONLY} text-fg-muted`}>·</span>
			<span className="sr-only">, </span>
		</>
	);
}

/**
 * The panel's hero: an arc of what is USED that grows as the context fills, around the share LEFT. A dashed ring
 * is a window or an amount not known yet, never an empty one; the words beside it carry every figure.
 */
function ContextGauge({ t, left, toCompaction, estimated, danger }: { t: TFunction; left: number | null; toCompaction: boolean; estimated: boolean; danger: boolean }) {
	const tone = danger ? "stroke-danger" : "stroke-accent";
	return (
		<div className="relative grid size-[5rem] shrink-0 place-items-center">
			<svg viewBox="0 0 80 80" aria-hidden="true" className="absolute inset-0 size-full -rotate-90" fill="none" data-gauge={left === null ? "unknown" : "known"}>
				{left === null ? (
					<circle cx="40" cy="40" r="35" strokeWidth="5" strokeDasharray="3 5.6" className="stroke-fg-muted/60" />
				) : (
					<>
						<circle cx="40" cy="40" r="35" strokeWidth="5" className="stroke-edge/50" />
						{left < 100 && (
							<circle cx="40" cy="40" r="35" strokeWidth="5" strokeLinecap="round" pathLength="100" strokeDasharray={`${100 - left} 100`} className={`usage-gauge-arc ${tone}`} />
						)}
					</>
				)}
			</svg>
			<span className="flex flex-col items-center leading-none">
				{left === null ? (
					<span aria-hidden="true" className="text-xl text-fg-muted">–</span>
				) : (
					<span className={`text-xl font-semibold tabular-nums tracking-tight ${danger ? "text-danger" : "text-fg"}`}>
						{/* A smaller "~" keeps an estimate inside the ring at three digits. */}
						{estimated && <span className="text-sm-plus font-normal">~</span>}
						{left}%
					</span>
				)}
				{left !== null && <span className="mt-1 text-micro text-fg-3">{t(toCompaction ? "harness.usageRemaining" : "harness.usageLeft")}</span>}
			</span>
		</div>
	);
}

/** The three kinds of tokens, one band: cache is grey because it is the cheap, re-read bulk. */
const SPLIT_TONES = { input: "bg-accent", output: "bg-agent", cache: "bg-fg-muted/55" } as const;

function TokenSplit({ t, usage }: { t: TFunction; usage: HarnessUsage }) {
	const parts = [
		{ key: "input", label: t("harness.usageInput"), value: usage.tokens.input },
		{ key: "output", label: t("harness.usageOutput"), value: usage.tokens.output },
		{ key: "cache", label: t("harness.usageCache"), value: usage.tokens.cacheRead + usage.tokens.cacheWrite },
	] as const;
	const total = parts.reduce((sum, part) => sum + part.value, 0);
	return (
		<>
			{total > 0 && (
				<div className="mt-2.5 flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
					{/* A share too thin to see still gets a sliver: a value in the legend should never be missing from the band. */}
					{parts.map((part) => part.value > 0 && <span key={part.key} className={`min-w-1 rounded-full ${SPLIT_TONES[part.key]}`} style={{ flexGrow: part.value / total }} />)}
				</div>
			)}
			<dl className="mt-2.5 grid grid-cols-3 gap-x-2">
				{parts.map((part) => (
					<div key={part.key} className="min-w-0">
						<dt className="flex items-center gap-1.5 truncate text-micro text-fg-3">
							<span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${SPLIT_TONES[part.key]}`} />
							{part.label}
						</dt>
						<dd className="mt-0.5 text-sm-plus font-medium tabular-nums text-fg">{usageTokens(part.value)}</dd>
					</div>
				))}
			</dl>
		</>
	);
}

function FootRow({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex items-baseline justify-between gap-3">
			<dt className="min-w-0 text-fg-2 text-pretty">{label}</dt>
			<dd className="max-w-[65%] shrink-0 text-end tabular-nums text-fg text-pretty">{value}</dd>
		</div>
	);
}

interface ComposerUsageMeterProps {
	usage: HarnessUsage | null;
	/** Why the last usage read failed; shown while no usage has been read. */
	usageError: string | null;
	/** The model the next turn runs. */
	model: MeterModel | undefined;
	/** Each open reads the usage again. */
	onOpen: () => void;
	/** Changes on every `/usage`: the panel opens. */
	openSignal: number;
}

/**
 * The composer's usage meter (mockup C): how much of the context is left and what the session spent, at a glance;
 * its pie fills with what is used, as a progress ring does, while its words say what is left;
 * its panel breaks the session down. Read-only: it changes nothing.
 */
export function ComposerUsageMeter({ usage, usageError, model, onOpen, openSignal }: ComposerUsageMeterProps) {
	const t = useT();
	const panelId = useId();
	const { triggerRef, panelRef } = usePopover({ haspopup: "dialog", onOpen });
	// Opens on a new /usage only: a meter that mounts again later must not pop its panel open by itself.
	const seenSignal = useRef(openSignal);
	useEffect(() => {
		if (openSignal === seenSignal.current) return;
		seenSignal.current = openSignal;
		if (triggerRef.current?.getAttribute("aria-expanded") !== "true") triggerRef.current?.click();
		requestAnimationFrame(() => panelRef.current?.focus());
	}, [openSignal]);
	// The kit caps the panel at the height it measured when placing it: new numbers may grow it.
	useEffect(() => overlayKit().scheduleReposition(), [usage, usageError, model]);

	const percent = contextPercent(usage, model);
	const full = fullAt(usage, model);
	const left = percent === null ? null : 100 - percent;
	const context = liveContext(usage);
	const estimated = context?.estimated === true;
	// The number is what fills the context, or none while that is unknown (right after a compaction): the session's
	// total, cache reads and all, lives in the panel and never stands in for it (review 2720 W1).
	const tokens = context ? approx(estimated, formatTokens(context.tokens)) : null;
	const cost = usage?.costUsd != null ? `$${formatUsd(usage.costUsd)}` : null;
	const limits = limitsOn(usage, model);
	const danger = percent !== null && percent >= CONTEXT_DANGER_PERCENT;
	const failed = usage === null && usageError !== null;
	const spent = usage !== null && usage.replies > 0;

	return (
		<>
			{/* Takes the row's free space and sizes its words to it: the full line only where it fits. */}
			<span className="flex min-w-[2.125rem] flex-1 justify-end [container-type:inline-size]">
			<button
				ref={triggerRef}
				type="button"
				aria-controls={panelId}
				data-popover-edge="[data-composer-card]"
				data-popover-align="end"
				className={`ghost flex min-w-0 shrink items-center gap-1.5 !border-transparent px-2 py-1 text-xs tabular-nums text-fg-2 hover:text-fg ${TOUCH_TARGET}`}
				data-testid="harness-usage-meter"
			>
				{/* Says what the button is; "Usage unavailable" already does. */}
				{!failed && <span className="sr-only">{t("harness.meterName")} </span>}
				<ContextPie percent={percent} danger={danger} />
				{usage === null && !failed && <span className="sr-only">{t("harness.usageLoading")}</span>}
				{failed && <span className="whitespace-nowrap">{t("harness.meterFailed")}</span>}
				{usage !== null && !spent && <span className="sr-only">{t("harness.usageNone")}</span>}
				{spent && tokens !== null && <span className={left === null ? "whitespace-nowrap" : NARROW_SR}>{t("harness.meterTokens", { tokens })}</span>}
				{spent && tokens !== null && left !== null && <Separator />}
				{left !== null && (
					<span className={`${ROOMY_SR} ${danger ? "text-danger" : ""}`}>
						<LeftWords text={t(full?.compaction ? "harness.meterToCompaction" : "harness.meterLeft", { percent: approx(estimated, String(left)) })} />
					</span>
				)}
				{estimated && <span className="sr-only">{t("harness.meterEstimated")}</span>}
				{cost !== null && spent && (tokens !== null || left !== null) && <Separator />}
				{cost !== null && spent && <span className={NARROW_SR}>{cost}</span>}
			</button>
			</span>
			<div
				ref={panelRef}
				id={panelId}
				role="dialog"
				tabIndex={-1}
				aria-label={t("harness.meterTitle")}
				className={`popover usage-popover w-[20rem] max-w-[calc(100vw-1.5rem)] !p-0 outline-none ${danger ? "usage-popover-danger" : ""}`}
				data-testid="harness-usage"
			>
				<div className="popover-title !px-4 !pb-1 !pt-3">{t("harness.meterTitle")}</div>
				{usage === null || usage.replies === 0 ? (
					<p className={`px-4 pb-3.5 pt-1 text-sm-plus ${usage === null && usageError ? "text-danger" : "text-fg-2"}`}>
						{usage !== null ? t("harness.usageNone") : usageError ? t("harness.usageFailed", { error: usageError }) : t("harness.usageLoading")}
					</p>
				) : (
					<>
						<section className="flex items-center gap-4 px-4 pb-3.5 pt-2" aria-label={t("harness.sessionContext")} data-testid="harness-usage-context">
							<ContextGauge t={t} left={left} toCompaction={full?.compaction === true} estimated={estimated} danger={danger} />
							<div className="min-w-0 flex-1">
								<p className="text-micro text-fg-3">{t("harness.usageContextNow")}</p>
								{context ? (
									<>
										<p className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
											<span className="text-xl-sm font-semibold tracking-tight text-fg">{approx(estimated, formatTokens(context.tokens))}</span>
											{full ? <span className="text-sm-plus text-fg-3">{t("harness.usageOfWindow", { window: formatTokens(full.tokens) })}</span> : null}
										</p>
										{full ? (
											<p className="mt-0.5 text-xs tabular-nums text-fg-2">
												{t(full.compaction ? "harness.usageToCompaction" : "harness.usageFree", { free: approx(estimated, formatTokens(Math.max(0, full.tokens - context.tokens))) })}
											</p>
										) : null}
										{limits && (
											<p className="mt-0.5 text-xs tabular-nums text-fg-3 text-pretty" data-testid="harness-usage-limits">
												{limits.compactAt === null
													? t("harness.usageCleanupAt", { cleanup: formatTokens(limits.cleanupAt) })
													: t("harness.usageLimits", { cleanup: formatTokens(limits.cleanupAt), compact: formatTokens(limits.compactAt) })}
											</p>
										)}
										{limits && full?.compaction && (
											<p className="mt-0.5 text-xs tabular-nums text-fg-3 text-pretty" data-testid="harness-usage-window">
												{t("harness.usageFullWindow", { window: formatTokens(limits.window) })}
											</p>
										)}
									</>
								) : (
									<p className="mt-0.5 text-sm-plus text-fg-2 text-pretty">{t("harness.sessionContextUnknown")}</p>
								)}
								{estimated && <p className="mt-1 text-xs text-fg-3 text-pretty">{t("harness.sessionContextEstimated")}</p>}
							</div>
						</section>
						<section className="usage-popover-section px-4 pb-3.5 pt-3" aria-label={t("harness.sessionTokens")} data-testid="harness-usage-tokens">
							<div className="flex items-baseline justify-between gap-3">
								<h3 className="text-xs font-normal text-fg-2">{t("harness.sessionTokens")}</h3>
								<span className="text-base font-semibold tabular-nums tracking-tight text-fg">{usageTokens(totalTokens(usage))}</span>
							</div>
							<TokenSplit t={t} usage={usage} />
						</section>
						{(usage.freedTokens > 0 || cost !== null || usage.subscription) && (
							<dl className="usage-popover-foot flex flex-col gap-1.5 px-4 py-2.5 text-xs" data-testid="harness-usage-estimates">
								{usage.freedTokens > 0 && <FootRow label={t("harness.sessionFreed")} value={`~${usageTokens(usage.freedTokens)}`} />}
								{(cost !== null || usage.subscription) && (
									<FootRow label={t("harness.sessionCost")} value={cost === null ? t("harness.sessionCostSubscription") : usage.subscription ? t("harness.sessionCostPartial", { cost }) : cost} />
								)}
							</dl>
						)}
					</>
				)}
			</div>
		</>
	);
}

export default ComposerUsageMeter;
