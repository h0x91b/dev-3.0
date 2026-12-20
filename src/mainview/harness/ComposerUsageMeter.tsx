import { useEffect, useId, useRef } from "react";
import type { HarnessUsage } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { overlayKit, usePopover } from "../ui-kit/usePopover";
import { formatTokens, formatUsd } from "./composer-commands";
import { TOUCH_TARGET } from "./touch-target";

/** At this share of the window used, the meter turns red: pi compacts well before it on the defaults. */
const CONTEXT_DANGER_PERCENT = 90;

export function contextPercent(usage: HarnessUsage | null, contextWindow: number | undefined): number | null {
	if (!usage || usage.contextTokens === null || !contextWindow) return null;
	return Math.min(100, Math.round((usage.contextTokens / contextWindow) * 100));
}

/**
 * Where the meter's share of the row is too narrow for the whole line, these words leave the screen but stay in the
 * button's name, so its name always holds what it shows (WCAG 2.5.3). Written out whole, or Tailwind never generates them.
 */
const NARROW_SR = "sr-only whitespace-nowrap [@container(min-width:16rem)]:not-sr-only";
const WIDE_ONLY = "hidden [@container(min-width:16rem)]:inline";

const totalTokens = (usage: HarnessUsage) => usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite;

/** A ring that fills as the context does; a dashed track while the context is unknown, so it never reads as empty. */
function ContextRing({ percent }: { percent: number | null }) {
	const radius = 6;
	const length = 2 * Math.PI * radius;
	if (percent === null) {
		return (
			<svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 shrink-0" data-ring="unknown">
				<circle cx="8" cy="8" r={radius} fill="none" strokeWidth="1.5" strokeDasharray="2 2.71" className="stroke-fg-muted" />
			</svg>
		);
	}
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 shrink-0 -rotate-90">
			<circle cx="8" cy="8" r={radius} fill="none" strokeWidth="2.5" className="stroke-edge" />
			<circle
				cx="8"
				cy="8"
				r={radius}
				fill="none"
				strokeWidth="2.5"
				strokeLinecap="round"
				strokeDasharray={`${(percent / 100) * length} ${length}`}
				className={`transition-[stroke-dasharray] duration-300 ${percent >= CONTEXT_DANGER_PERCENT ? "stroke-danger" : "stroke-accent"}`}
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

function Row({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex items-baseline justify-between gap-2.5 px-2.5 py-[5px]">
			<dt className="text-fg-2">{label}</dt>
			<dd className="text-end tabular-nums text-fg">{value}</dd>
		</div>
	);
}

interface ComposerUsageMeterProps {
	usage: HarnessUsage | null;
	/** Why the last usage read failed; shown while no usage has been read. */
	usageError: string | null;
	/** The window of the model the next turn runs. */
	contextWindow: number | undefined;
	/** Each open reads the usage again. */
	onOpen: () => void;
	/** Changes on every `/usage`: the panel opens. */
	openSignal: number;
}

/**
 * The composer's usage meter (mockup C): how much of the context is left and what the session spent, at a glance;
 * its panel breaks the session down. Read-only: it changes nothing.
 */
export function ComposerUsageMeter({ usage, usageError, contextWindow, onOpen, openSignal }: ComposerUsageMeterProps) {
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
	useEffect(() => overlayKit().scheduleReposition(), [usage, usageError, contextWindow]);

	const percent = contextPercent(usage, contextWindow);
	const left = percent === null ? null : 100 - percent;
	// The number is what fills the context, or none while that is unknown (right after a compaction): the session's
	// total, cache reads and all, lives in the panel and never stands in for it (review 2720 W1).
	const tokens = usage?.contextTokens != null ? formatTokens(usage.contextTokens) : null;
	const cost = usage?.costUsd != null ? `$${formatUsd(usage.costUsd)}` : null;
	const danger = percent !== null && percent >= CONTEXT_DANGER_PERCENT;
	const failed = usage === null && usageError !== null;
	const spent = usage !== null && usage.replies > 0;

	return (
		<>
			{/* Takes the row's free space and sizes its words to it: the full line only where it fits. */}
			<span className="flex min-w-0 flex-1 justify-end [container-type:inline-size]">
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
				<ContextRing percent={percent} />
				{usage === null && !failed && <span className="sr-only">{t("harness.usageLoading")}</span>}
				{failed && <span className="whitespace-nowrap">{t("harness.meterFailed")}</span>}
				{usage !== null && !spent && <span className="sr-only">{t("harness.usageNone")}</span>}
				{spent && tokens !== null && <span className={left === null ? "whitespace-nowrap" : NARROW_SR}>{t("harness.meterTokens", { tokens })}</span>}
				{spent && tokens !== null && left !== null && <Separator />}
				{left !== null && (
					<span className={`whitespace-nowrap ${danger ? "text-danger" : ""}`}>
						<LeftWords text={t("harness.meterLeft", { percent: String(left) })} />
					</span>
				)}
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
				className="popover w-[20rem] max-w-[calc(100vw-1.5rem)] outline-none"
				data-testid="harness-usage"
			>
				<div className="popover-title">{t("harness.meterTitle")}</div>
				<div className="flex flex-col pb-1 text-sm-plus">
					{usage === null ? (
						<p className={`px-2.5 py-[5px] ${usageError ? "text-danger" : "text-fg-2"}`}>{usageError ? t("harness.usageFailed", { error: usageError }) : t("harness.usageLoading")}</p>
					) : usage.replies === 0 ? (
						<p className="px-2.5 py-[5px] text-fg-2">{t("harness.usageNone")}</p>
					) : (
						<>
							{percent !== null && (
								<div className="mx-2.5 mb-2 mt-1 h-1.5 overflow-hidden rounded-full bg-edge/45" aria-hidden>
									<div className={`h-full rounded-full ${percent >= CONTEXT_DANGER_PERCENT ? "bg-danger" : "bg-accent"}`} style={{ width: `${percent}%` }} />
								</div>
							)}
							<dl className="flex flex-col">
								<Row
									label={t("harness.sessionContext")}
									value={
										usage.contextTokens === null
											? t("harness.sessionContextUnknown")
											: contextWindow && left !== null
												? t("harness.sessionContextOf", { used: formatTokens(usage.contextTokens), window: formatTokens(contextWindow), percent: String(left) })
												: formatTokens(usage.contextTokens)
									}
								/>
								<Row label={t("harness.sessionTokens")} value={formatTokens(totalTokens(usage))} />
								<Row
									label={t("harness.sessionTokenSplit")}
									value={`${formatTokens(usage.tokens.input)} / ${formatTokens(usage.tokens.output)} / ${formatTokens(usage.tokens.cacheRead + usage.tokens.cacheWrite)}`}
								/>
								{usage.freedTokens > 0 && <Row label={t("harness.sessionFreed")} value={`~${formatTokens(usage.freedTokens)}`} />}
								{(cost !== null || usage.subscription) && (
									<Row label={t("harness.sessionCost")} value={cost === null ? t("harness.sessionCostSubscription") : usage.subscription ? t("harness.sessionCostPartial", { cost }) : cost} />
								)}
							</dl>
						</>
					)}
				</div>
			</div>
		</>
	);
}

export default ComposerUsageMeter;
