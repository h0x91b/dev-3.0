import { useLocale, useT } from "../i18n";
import { HARNESS_MEASURE } from "./column";
import { HarnessIcon } from "./HarnessIcon";
import { openAccountPicker } from "./open-composer-menu";
import { TOUCH_TARGET } from "./touch-target";

/** What was sent has not gone yet: every subscription Auto may use is at its limit, and it goes by itself on the first that opens. */
export function LimitWaitNote({ taskId, until }: { taskId: string; until: number | null }) {
	const t = useT();
	const [locale] = useLocale();
	const time = until && new Date(until).toLocaleString(locale, { ...(new Date(until).toDateString() === new Date().toDateString() ? {} : { month: "short", day: "numeric" }), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
	return (
		<div role="status" className={`${HARNESS_MEASURE} flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] bg-raised px-3 py-3 text-sm text-fg`} data-testid="harness-limit-wait">
			<div className="flex min-w-0 flex-[1_1_16rem] items-start gap-2">
				<HarnessIcon name="timer" className="mt-0.5 size-4 shrink-0 text-fg-3" />
				<div className="space-y-0.5 text-pretty">
					<h3 className="font-semibold">{t("harness.limitAllTitle")}</h3>
					<p className="text-fg-2">{t("harness.limitUnsentBody")}</p>
					{time && <p className="tabular-nums text-fg-2">{t("harness.limitUntil", { time })}</p>}
				</div>
			</div>
			<div className="dev3-ui flex"><button type="button" className={`primary ${TOUCH_TARGET}`} onClick={() => openAccountPicker(taskId)}>{t("harness.limitSwitch")}</button></div>
		</div>
	);
}
