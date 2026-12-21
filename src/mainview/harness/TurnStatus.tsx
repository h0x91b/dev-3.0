import { HarnessIcon } from "./HarnessIcon";
import { useEffect, useState } from "react";
import type { HarnessTurnStats } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { HARNESS_FIT } from "./column";
import { formatTokens, formatUsd } from "./composer-commands";
import { cachedPercent, formatClock, turnTokens, workMs } from "./turn-figures";

type TFunction = ReturnType<typeof useT>;

function Separator() {
	return <span aria-hidden="true" className="px-1 text-fg-muted">·</span>;
}

/**
 * A turn's figures after its time: the tool count always, then tokens from a 28rem column, cache and cost from 40rem.
 * They drop right to left as the stream column narrows (its container query); a zero or unknown figure is left out.
 */
function TurnFigures({ stats }: { stats: HarnessTurnStats }) {
	const t = useT();
	const tokens = turnTokens(stats);
	const cached = cachedPercent(stats);
	return (
		<>
			{stats.toolCalls > 0 && (
				<span className="whitespace-nowrap">
					<Separator />
					{t.plural("harness.turnTools", stats.toolCalls)}
				</span>
			)}
			{tokens > 0 && (
				<span className="hidden whitespace-nowrap [@container(min-width:28rem)]:inline">
					<Separator />
					{t("harness.meterTokens", { tokens: formatTokens(tokens) })}
				</span>
			)}
			{cached !== null && (
				<span className="hidden whitespace-nowrap [@container(min-width:40rem)]:inline">
					<Separator />
					{t("harness.turnCached", { percent: String(cached) })}
				</span>
			)}
			{stats.costUsd !== null && (
				<span className="hidden whitespace-nowrap [@container(min-width:40rem)]:inline">
					<Separator />${formatUsd(stats.costUsd)}
				</span>
			)}
		</>
	);
}

/** Every figure in words, for the tooltip and screen readers: the line itself drops some on a narrow column. */
export function turnDetail(t: TFunction, stats: HarnessTurnStats): string {
	const { input, output, cacheRead, cacheWrite } = stats.tokens;
	const parts = [
		t("harness.turnDetailCalls", { model: String(stats.modelCalls), tools: String(stats.toolCalls), failed: String(stats.failedToolCalls) }),
		t("harness.turnDetailTokens", { input: formatTokens(input), cached: formatTokens(cacheRead), written: formatTokens(cacheWrite), output: formatTokens(output) }),
	];
	if (stats.subagentTokens > 0) parts.push(t("harness.turnDetailSubagents", { tokens: formatTokens(stats.subagentTokens) }));
	if (stats.waitedMs >= 1000) parts.push(t("harness.turnDetailWaited", { time: formatClock(stats.waitedMs) }));
	return parts.join("; ");
}

function useSecondTick(): void {
	const [, setTick] = useState(0);
	useEffect(() => {
		const id = window.setInterval(() => setTick((n) => n + 1), 1000);
		return () => window.clearInterval(id);
	}, []);
}

interface TurnStatusProps {
	/** What the turn is doing now, in words. */
	label: string;
	/** The host's last push; null before the first. */
	stats: HarnessTurnStats | null;
	/** When `stats` arrived (`performance.now()`): the clock ticks on from there. */
	receivedAt: number;
}

/**
 * The running turn's one status line (mockup C): what it does now, its working time and its figures so far.
 * It stays for the whole turn, reply text included; once the turn ends its numbers live on in the turn footer.
 */
export function TurnStatus({ label, stats, receivedAt }: TurnStatusProps) {
	const t = useT();
	useSecondTick();
	const elapsed = performance.now() - receivedAt;
	const time = (stats ? workMs(stats) : 0) + elapsed;
	const retry = stats?.phase?.kind === "retrying" ? stats.phase : null;
	const remaining = retry && (retry.dueAt ? retry.dueAt - Date.now() : retry.delayMs - elapsed);
	const countdown = retry && t("harness.activityRetrying", {
		attempt: String(retry.attempt), max: String(retry.maxAttempts), seconds: String(Math.max(0, Math.ceil((remaining ?? 0) / 1000))),
	});
	return (
		<p
			className={`flex ${HARNESS_FIT} items-center gap-3 rounded-[10px] bg-accent/[0.08] px-3 py-2 text-sm-plus tabular-nums`}
			data-testid="harness-working"
			title={stats ? turnDetail(t, stats) : undefined}
		>
			<HarnessIcon name="timer" className="size-3.5 shrink-0 text-accent motion-safe:animate-pulse" />
			{/* Only the label is announced: a screen reader hears the phase change, never the seconds. */}
			<span role="status" className="min-w-0 font-semibold text-fg" data-testid="harness-working-label">
				{countdown ? <><span aria-hidden="true">{countdown}</span><span className="sr-only">{label}</span></> : label}
			</span>
			<span aria-hidden="true" className="shrink-0 whitespace-nowrap text-fg-2" data-testid="harness-working-figures">
				{formatClock(time)}
				{stats && <TurnFigures stats={stats} />}
			</span>
			{stats && <span className="sr-only">{turnDetail(t, stats)}</span>}
		</p>
	);
}

/**
 * The line under an ended turn: its working time and figures, from the ledger's `run-end.stats`. Only the newest turn
 * shows it at rest; an older one shows it on hover or focus inside the turn (its place is kept, so nothing moves).
 * A stopped turn always says so: that is an outcome, not a statistic.
 */
export function TurnFooter({ stats, newest, stopped }: { stats: HarnessTurnStats; newest: boolean; stopped: boolean }) {
	const t = useT();
	const time = formatClock(workMs(stats));
	const resting = newest || stopped;
	return (
		<p
			className={`text-xs tabular-nums text-fg-2 ${resting ? "" : "opacity-0 transition-opacity duration-150 group-hover/turn:opacity-100 group-focus-within/turn:opacity-100 [@media(hover:none)]:opacity-100"}`}
			title={turnDetail(t, stats)}
			data-testid="harness-turn-footer"
			data-newest={newest || undefined}
		>
			<span className="whitespace-nowrap">{stopped ? t("harness.turnStoppedAfter", { time }) : time}</span>
			<TurnFigures stats={stats} />
			<span className="sr-only">. {turnDetail(t, stats)}</span>
		</p>
	);
}
