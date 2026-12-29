import { useEffect, useId, useRef } from "react";
import type { HarnessModelOption, HarnessUsage, HarnessUsageLimits } from "../../shared/harness-conversation";
import { type AgentRateLimitSnapshot, headerPillWindows, isUnlimitedRateLimitSnapshot, RATE_LIMIT_WARN_PERCENT, worstSnapshotWindow } from "../../shared/rate-limits";
import { AccountQuotaLines, CapturedAgeSuffix, LimitMiniBars, severityText, useWindowLabel } from "../components/rate-limit-ui";
import { type TFunction, useT } from "../i18n";
import { overlayKit, usePopover } from "../ui-kit/usePopover";
import { formatTokens, formatUsd } from "./composer-commands";
import { TOUCH_TARGET } from "./touch-target";

/** At this share used, the meter turns red. */
const CONTEXT_DANGER_PERCENT = 90;

/** What the meters need of the model the next turn runs. */
export type MeterModel = Pick<HarnessModelOption, "contextWindow" | "limits">;

/**
 * The token points the next turn runs with: the user's own, or dev3's (`contextPoints`); null while the model's window is unknown.
 * Never the last turn's record: limits changed since would then show only after another turn.
 */
const limitsOf = (model: MeterModel | undefined): HarnessUsageLimits | null => model?.limits ?? null;

/** What the progress is measured against: the compaction point where one is known, else the window. */
export function fullAt(model: MeterModel | undefined): { tokens: number; compaction: boolean } | null {
	const compactAt = limitsOf(model)?.compactAt;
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
	const full = fullAt(model);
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
	const full = fullAt(model);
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
/** The same two steps with the account's limits in the line: later by the room their bars and warning figure take. */
const NARROW_SR_LIMITS = "sr-only whitespace-nowrap [@container(min-width:27.5rem)]:not-sr-only [@container(min-width:27.5rem)]:!whitespace-nowrap";
const WIDE_ONLY_LIMITS = "hidden [@container(min-width:27.5rem)]:inline";
const ROOMY_SR_LIMITS = "sr-only whitespace-nowrap [@container(min-width:11rem)]:not-sr-only [@container(min-width:11rem)]:!whitespace-nowrap";
const STEPS = { narrow: NARROW_SR, wideOnly: WIDE_ONLY, roomy: ROOMY_SR };
const STEPS_WITH_LIMITS = { narrow: NARROW_SR_LIMITS, wideOnly: WIDE_ONLY_LIMITS, roomy: ROOMY_SR_LIMITS };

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
function LeftWords({ text, narrow }: { text: string; narrow: string }) {
	const [before, inner = "", after = ""] = text.split(/\[(.*?)\]/);
	return (
		<>
			{before}
			{inner && <span className={narrow}>{inner}</span>}
			{after}
		</>
	);
}

/** A dot between the meter's figures where they show; a comma for a screen reader always. */
function Separator({ wideOnly }: { wideOnly: string }) {
	return (
		<>
			<span aria-hidden className={`${wideOnly} text-fg-muted`}>·</span>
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
		<div className="flex shrink-0 flex-col items-center">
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
				{left === null ? (
					<span aria-hidden="true" className="text-xl leading-none text-fg-muted">–</span>
				) : (
					// Proportional digits: a tabular "1" carries side space that pushes "1%" and "100%" off centre.
					<span className={`text-xl font-semibold leading-none tracking-tight ${danger ? "text-danger" : "text-fg"}`}>
						{/* A smaller "~" keeps an estimate inside the ring at three digits. */}
						{estimated && <span className="text-sm-plus font-normal leading-none">~</span>}
						{left}%
					</span>
				)}
			</div>
			{left !== null && <span className="text-micro text-fg-3">{t(toCompaction ? "harness.usageRemaining" : "harness.usageLeft")}</span>}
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

/** The account's limit windows beside the context: bars wherever they fit, figures in a wide row, the fullest one's from the warning point. */
function LimitsGlance({ t, limits }: { t: TFunction; limits: AgentRateLimitSnapshot }) {
	const labelOf = useWindowLabel();
	if (isUnlimitedRateLimitSnapshot(limits)) {
		return (
			<span className="contents" data-testid="harness-meter-limits">
				<span className="sr-only">{t("harness.accountLimits")}: {t("rateLimits.unlimited")}, </span>
				<span className="hidden [@container(min-width:7rem)]:block"><LimitMiniBars windows={[null]} /></span>
				<span aria-hidden="true" className="hidden whitespace-nowrap text-fg-3 [@container(min-width:35rem)]:inline">{t("rateLimits.unlimited")}</span>
				<span aria-hidden="true" className="hidden h-3 w-px bg-edge [@container(min-width:7rem)]:block" />
			</span>
		);
	}
	const windows = headerPillWindows(limits);
	const worst = worstSnapshotWindow({ ...limits, windows });
	if (windows.length === 0) return null;
	const percentOf = (usedPercent: number) => Math.round(usedPercent);
	const warned = worst && percentOf(worst.usedPercent) >= RATE_LIMIT_WARN_PERCENT;
	return (
		<span className="contents" data-testid="harness-meter-limits">
			<span className="sr-only">
				{t("harness.accountLimits")}: {windows.map((w) => `${labelOf(w)} ${w.expired ? t("rateLimits.expiredHint") : t("rateLimits.percentUsed", { percent: percentOf(w.usedPercent) })}`).join(", ")},{" "}
			</span>
			<span className="hidden [@container(min-width:7rem)]:block">
				<LimitMiniBars windows={windows} />
			</span>
			<span aria-hidden="true" className="hidden whitespace-nowrap [@container(min-width:35rem)]:inline">
				{windows.map((w, i) => (
					<span key={w.id}>
						{i > 0 && <span className="mx-1 text-fg-muted">·</span>}
						<span className="text-fg-3">{labelOf(w)}</span> {w.expired ? <span className="text-fg-3">–</span> : <span className={severityText(percentOf(w.usedPercent))}>{percentOf(w.usedPercent)}%</span>}
					</span>
				))}{" "}
				{worst && <span className="text-fg-3">{t("rateLimits.used")}</span>}
			</span>
			{warned && (
				<span aria-hidden="true" className={`hidden whitespace-nowrap [@container(min-width:16rem)]:inline [@container(min-width:35rem)]:!hidden ${severityText(percentOf(worst.usedPercent))}`}>
					{labelOf(worst)} {percentOf(worst.usedPercent)}%
				</span>
			)}
			<span aria-hidden="true" className="hidden h-3 w-px bg-edge [@container(min-width:7rem)]:block" />
		</span>
	);
}

/** The account's limit windows with their resets; they cover every chat and app on the subscription, not this session. */
function LimitsSection({ t, limits }: { t: TFunction; limits: AgentRateLimitSnapshot }) {
	const now = Date.now();
	return (
		<section className="usage-popover-section flex flex-col gap-1.5 px-4 pb-3.5 pt-3 text-xs" aria-label={t("harness.accountLimits")} data-testid="harness-usage-account-limits">
			<h3 className="font-normal text-fg-2">
				{t("harness.accountLimits")}
				{isUnlimitedRateLimitSnapshot(limits) && <CapturedAgeSuffix capturedAt={limits.capturedAt} now={now} />}
			</h3>
			{isUnlimitedRateLimitSnapshot(limits) && <span className="text-success-strong">{t("rateLimits.unlimited")}</span>}
			<AccountQuotaLines snap={limits} now={now} />
			{limits.assumed && <span className="text-fg-3">{t("rateLimits.fromCodex")}</span>}
		</section>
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
	/** The subscription limits of the account the next turn runs on; null while none is known. */
	accountLimits?: AgentRateLimitSnapshot | null;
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
export function ComposerUsageMeter({ usage, usageError, model, accountLimits = null, onOpen, openSignal }: ComposerUsageMeterProps) {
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
	useEffect(() => overlayKit().scheduleReposition(), [usage, usageError, model, accountLimits]);

	const percent = contextPercent(usage, model);
	const full = fullAt(model);
	const left = percent === null ? null : 100 - percent;
	const context = liveContext(usage);
	const estimated = context?.estimated === true;
	// The number is what fills the context, or none while that is unknown (right after a compaction): the session's
	// total, cache reads and all, lives in the panel and never stands in for it (review 2720 W1).
	const tokens = context ? approx(estimated, formatTokens(context.tokens)) : null;
	const cost = usage?.costUsd != null ? `$${formatUsd(usage.costUsd)}` : null;
	const limits = limitsOf(model);
	const danger = percent !== null && percent >= CONTEXT_DANGER_PERCENT;
	const failed = usage === null && usageError !== null;
	const steps = accountLimits ? STEPS_WITH_LIMITS : STEPS;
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
				{accountLimits && <LimitsGlance t={t} limits={accountLimits} />}
				<ContextPie percent={percent} danger={danger} />
				{usage === null && !failed && <span className="sr-only">{t("harness.usageLoading")}</span>}
				{failed && <span className="whitespace-nowrap">{t("harness.meterFailed")}</span>}
				{usage !== null && !spent && <span className="sr-only">{t("harness.usageNone")}</span>}
				{spent && tokens !== null && <span className={left === null ? "whitespace-nowrap" : steps.narrow}>{t("harness.meterTokens", { tokens })}</span>}
				{spent && tokens !== null && left !== null && <Separator wideOnly={steps.wideOnly} />}
				{left !== null && (
					<span className={`${steps.roomy} ${danger ? "text-danger" : ""}`}>
						<LeftWords narrow={steps.narrow} text={t(full?.compaction ? "harness.meterToCompaction" : "harness.meterLeft", { percent: approx(estimated, String(left)) })} />
					</span>
				)}
				{estimated && <span className="sr-only">{t("harness.meterEstimated")}</span>}
				{cost !== null && spent && (tokens !== null || left !== null) && <Separator wideOnly={steps.wideOnly} />}
				{cost !== null && spent && <span className={steps.narrow}>{cost}</span>}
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
					<>
						<p className={`px-4 pb-3.5 pt-1 text-sm-plus ${usage === null && usageError ? "text-danger" : "text-fg-2"}`}>
							{usage !== null ? t("harness.usageNone") : usageError ? t("harness.usageFailed", { error: usageError }) : t("harness.usageLoading")}
						</p>
						{accountLimits && <LimitsSection t={t} limits={accountLimits} />}
					</>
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
						{accountLimits && <LimitsSection t={t} limits={accountLimits} />}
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
