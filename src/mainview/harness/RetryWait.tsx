import { useEffect, useRef, useState } from "react";
import { isRestartHeld } from "../../shared/restart-wait";
import type { HarnessRecovery } from "../../shared/harness-conversation";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { HARNESS_MEASURE } from "./column";
import { HarnessIcon } from "./HarnessIcon";
import { openAccountPicker } from "./open-composer-menu";
import { providerFailureTitle } from "./provider-failure";
import { TOUCH_TARGET } from "./touch-target";
import { formatClock } from "./turn-figures";

/** Past this a countdown says less than the time of day. */
const CLOCK_AFTER_MS = 10 * 60_000;

interface Props {
	projectId: string;
	taskId: string;
	recovery: HarnessRecovery;
	wait: NonNullable<HarnessRecovery["wait"]>;
	blocked: boolean;
	refresh: () => Promise<void>;
}

/** The reply failed on something that passes: dev3 tries again by itself, and nothing here waits for the user. */
export function RetryWait({ projectId, taskId, recovery, wait, blocked, refresh }: Props) {
	const t = useT();
	const [locale] = useLocale();
	const [now, setNow] = useState(Date.now);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState("");
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => {
			mounted.current = false;
			clearInterval(timer);
		};
	}, []);
	const day = new Date(wait.due).toDateString() === new Date(now).toDateString() ? {} : ({ month: "short", day: "numeric" } as const);
	const left = Math.max(0, Math.ceil((wait.due - now) / 1_000));
	const when = left === 0
		? t("harness.waitNow")
		: wait.due - now > CLOCK_AFTER_MS
			? t("harness.waitAt", { time: new Intl.DateTimeFormat(locale, { ...day, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(wait.due) })
			: t("harness.waitIn", { time: formatClock(left * 1_000) });
	const act = async (call: () => Promise<boolean>) => {
		setBusy(true);
		setFailure("");
		// A try may have begun by itself meanwhile: the conversation as the host has it says which.
		let held = false;
		const done = await call().catch((error) => {
			held = isRestartHeld(error);
			return false;
		});
		await refresh();
		if (!mounted.current) return;
		if (!done) setFailure(t(held ? "harness.restartHeld" : "harness.waitUnchanged"));
		setBusy(false);
	};
	const { runId, failure: cause } = recovery;
	return (
		<div role="status" className={`${HARNESS_MEASURE} flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] bg-raised px-3 py-3 text-sm text-fg`} data-testid="harness-retry-wait">
			<div className="flex min-w-0 flex-[1_1_16rem] items-start gap-2">
				<HarnessIcon name="timer" className="mt-0.5 size-4 shrink-0 text-fg-3" />
				<div className="space-y-0.5 text-pretty">
					<h3 className="font-semibold">{wait.limit ? t(wait.limit === "auto" ? "harness.limitAllTitle" : "harness.limitTitle") : cause ? providerFailureTitle(t, cause) : t(wait.offline ? "harness.waitOffline" : "harness.waitService")}</h3>
					<p className="text-fg-2">{t(wait.limit === "auto" ? "harness.limitAllBody" : wait.limit ? "harness.limitBody" : "harness.waitBody")}</p>
					{/* It ticks every second: read on demand, never announced. */}
					<p aria-live="off" className="tabular-nums text-fg-2">{when}</p>
					{failure && <p>{failure}</p>}
				</div>
			</div>
			<div className="dev3-ui flex flex-wrap items-center gap-2">
				{wait.limit && <button type="button" className={`primary ${TOUCH_TARGET}`} disabled={blocked} onClick={() => openAccountPicker(taskId)}>{t("harness.limitSwitch")}</button>}
				<button type="button" className={TOUCH_TARGET} disabled={blocked || busy} onClick={() => act(async () => (await api.request.retryHarnessTurn({ projectId, taskId, runId })).retried)}>{t("harness.waitTryNow")}</button>
				<button type="button" className={`ghost ${TOUCH_TARGET}`} disabled={busy} onClick={() => act(async () => (await api.request.stopHarnessRetry({ projectId, taskId, runId })).stopped)}>{t("harness.waitStop")}</button>
			</div>
		</div>
	);
}
