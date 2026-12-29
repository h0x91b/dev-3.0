import { useEffect, useId, useState } from "react";
import type { HarnessConversation } from "../../shared/harness-conversation";
import { useT, type TranslationKey } from "../i18n";
import { HARNESS_MEASURE } from "./column";
import { HarnessIcon } from "./HarnessIcon";
import { TOUCH_TARGET } from "./touch-target";
import { formatClock } from "./turn-figures";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

type Handoff = NonNullable<HarnessConversation["handoff"]>;

/** Before this the wait reads "Started just now": a ticking clock in the first seconds is noise. */
export const HANDOFF_CLOCK_AFTER_MS = 10_000;
/** From here a long conversation is the likely reason, and the panel says so. */
export const HANDOFF_SLOW_AFTER_MS = 90_000;

/** The host's failure codes that have words. Anything else shows the title alone: an error string can quote the conversation. */
const FAILURE_REASONS: Record<string, TranslationKey> = {
	source: "harness.handoffErrorSource",
	account: "harness.handoffErrorAccount",
	payment: "harness.handoffErrorPayment",
	model: "harness.handoffErrorModel",
	summary: "harness.handoffErrorSummary",
	cancelled: "harness.handoffErrorCancelled",
	restart: "harness.handoffErrorRestart",
	interrupted: "harness.handoffErrorInterrupted",
	storage: "harness.handoffErrorStorage",
	missing: "harness.handoffErrorMissing",
};

/** Records written before `startedAt` existed fall back to when this window first saw the summary running. */
const firstSeen = new Map<string, number>();

function startedAtMs(key: string, startedAt: string | undefined): number {
	const parsed = startedAt ? Date.parse(startedAt) : Number.NaN;
	if (Number.isFinite(parsed)) return parsed;
	if (!firstSeen.has(key)) firstSeen.set(key, Date.now());
	return firstSeen.get(key) as number;
}

function useNow(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, []);
	return now;
}

/** Where the conversation goes: the source agent, a calm flow, dev3 Agent. Read once as a sentence. */
function HandoffRoute({ source }: { source: string | null }) {
	const t = useT();
	const from = source ?? t("harness.handoffSourceUnknown");
	return (
		<p className="flex flex-wrap items-center justify-center gap-2 text-xs font-medium" aria-label={t("harness.handoffRoute", { source: from })}>
			<span aria-hidden="true" className="harness-handoff-chip inline-flex max-w-[14rem] items-center gap-1.5 truncate rounded-full px-2.5 py-1 text-fg-2">
				<HarnessIcon name="terminal" className="size-3.5 shrink-0" />
				<span className="truncate">{from}</span>
			</span>
			<span aria-hidden="true" className="harness-handoff-flow inline-flex items-center gap-1 text-accent">
				<span className="size-1 rounded-full bg-current" />
				<span className="size-1 rounded-full bg-current" />
				<span className="size-1 rounded-full bg-current" />
			</span>
			<span aria-hidden="true" className="harness-handoff-chip harness-handoff-target inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-accent">
				<HarnessIcon name="sparkles" className="size-3.5 shrink-0" />
				{OWN_AGENT_NAME}
			</span>
		</p>
	);
}

interface HandoffProgressProps {
	/** The conversation key: the fallback clock's identity. */
	conversationKey: string;
	handoff: Handoff;
	/** Migrate to dev3 Agent: the chat takes over once the summary is ready. */
	migrating: boolean;
	/** The agent whose conversation is summarized, when the task has exactly one kind; null names no agent. */
	source: string | null;
}

/** The new chat while its summary is written: centered where the conversation will be, honest about what it waits for. */
export function HandoffProgress({ conversationKey, handoff, migrating, source }: HandoffProgressProps) {
	const t = useT();
	const titleId = useId();
	const now = useNow();
	const elapsed = Math.max(0, now - startedAtMs(conversationKey, handoff.startedAt));
	const title = t(migrating ? "harness.migrationProgressTitle" : "harness.handoffProgressTitle");
	return (
		<div className="flex min-h-full items-center justify-center px-4 py-8 sm:px-6" data-testid="harness-handoff-progress">
			<section aria-labelledby={titleId} className="harness-handoff-card w-full max-w-[32rem] rounded-[18px] px-5 py-7 text-center sm:px-8">
				<HandoffRoute source={source} />
				{/* Only the title is live: a screen reader hears that the summary started, never the seconds. */}
				<div role="status">
					<h2 id={titleId} className="mt-5 text-base font-semibold text-fg text-balance">
						{title}
					</h2>
				</div>
				<p className="mx-auto mt-2 max-w-[26rem] text-sm leading-relaxed text-fg-2 text-pretty">
					{t(migrating ? "harness.migrationProgressBody" : "harness.handoffProgressBody")}
				</p>
				<p className="mt-4 text-xs tabular-nums text-fg-2" data-testid="harness-handoff-elapsed">
					{elapsed < HANDOFF_CLOCK_AFTER_MS ? t("harness.handoffJustStarted") : t("harness.handoffElapsed", { time: formatClock(elapsed) })}
				</p>
				{elapsed >= HANDOFF_SLOW_AFTER_MS && (
					<p className="mt-1 text-xs text-fg-muted text-pretty" data-testid="harness-handoff-slow">
						{t("harness.handoffSlow")}
					</p>
				)}
				<p className="harness-handoff-note mx-auto mt-5 max-w-[26rem] pt-4 text-xs leading-relaxed text-fg-muted text-pretty">
					{t(migrating ? "harness.migrationProgressNote" : "harness.handoffProgressNote")}
				</p>
			</section>
		</div>
	);
}

interface HandoffFailedProps {
	handoff: Handoff;
	/** This window saw the chat migrating: the host clears that mark when the summary settles. */
	migrating: boolean;
}

/** A summary that never arrived, in place of the conversation: what failed, that nothing moved, and what still works. */
export function HandoffFailed({ handoff, migrating }: HandoffFailedProps) {
	const t = useT();
	const reason = handoff.error ? FAILURE_REASONS[handoff.error] : undefined;
	return (
		<div className="flex min-h-full items-center justify-center px-4 py-8 sm:px-6" data-testid="harness-handoff-failed">
			<section role="alert" className="harness-handoff-card w-full max-w-[32rem] rounded-[18px] px-5 py-7 text-center sm:px-8" data-tone="danger">
				<HarnessIcon name="triangle-alert" className="mx-auto size-5 text-danger" />
				<h2 className="mt-3 text-base font-semibold text-fg text-balance">
					{t(migrating ? "harness.migrationFailedTitle" : "harness.handoffFailedTitle")}
				</h2>
				{reason && <p className="mt-2 text-sm text-fg-2 text-pretty">{t(reason)}</p>}
				<p className="harness-handoff-note mx-auto mt-5 max-w-[26rem] pt-4 text-xs leading-relaxed text-fg-muted text-pretty">
					{t(migrating ? "harness.migrationFailedNote" : "harness.handoffFailedNote")}
				</p>
			</section>
		</div>
	);
}

export function ConversationHandoff({ handoff, onToggle }: { handoff: Handoff; onToggle: (open: boolean) => void }) {
	const t = useT();
	if (handoff.state === "preparing") {
		return <p role="status" className="text-sm text-fg-2">{t("harness.handoffPreparing")}</p>;
	}
	if (!handoff.summary || handoff.state === "failed") {
		return <p role="alert" className="text-sm text-danger">{t("harness.handoffFailed")}</p>;
	}
	return (
		<details onToggle={(event) => onToggle(event.currentTarget.open)} className={`${HARNESS_MEASURE} min-w-0 rounded-lg bg-raised px-3 text-sm`}>
			<summary className={`cursor-pointer py-2.5 font-medium text-fg marker:text-fg-3 ${TOUCH_TARGET}`}>
				{t("harness.handoffTitle")}
				{handoff.state === "partial" && (
					<span className="ms-2 text-xs text-warning-strong">{t("harness.handoffPartial")}</span>
				)}
			</summary>
			<p className="whitespace-pre-wrap break-words pb-3 leading-relaxed text-fg-2">{handoff.summary}</p>
		</details>
	);
}
