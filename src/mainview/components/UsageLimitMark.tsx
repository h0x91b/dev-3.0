import type { Task } from "../../shared/types";
import { useSharedNow } from "../hooks/useNow";
import { useLocale, useT } from "../i18n";
import Tooltip from "./Tooltip";

export function taskUsageLimit(task: Task) {
	return task.status === "user-questions" && !task.customColumnId && !task.hibernated ? task.usageLimit : undefined;
}

export default function UsageLimitMark({ limit, showLabel = false, id }: { limit: NonNullable<Task["usageLimit"]>; showLabel?: boolean; id?: string }) {
	const t = useT();
	const now = useSharedNow();
	const reset = limit.resetsAt && limit.resetsAt > now ? new Date(limit.resetsAt) : null;
	const [locale] = useLocale();
	const sameDay = reset?.toDateString() === new Date(now).toDateString();
	const label = reset
		? t("task.limitUntil", { time: new Intl.DateTimeFormat(locale, {
			...(sameDay ? {} : { day: "numeric", month: "short" }),
			hour: "2-digit", minute: "2-digit",
		}).format(reset) })
		: t(showLabel ? "task.limit" : "task.usageLimitReached");
	return (
		<Tooltip content={label} disabled={showLabel}>
			<span id={id} role={showLabel ? undefined : "img"} aria-label={showLabel ? undefined : label} className={`inline-flex max-w-full shrink-0 items-center gap-1.5 ${showLabel ? "text-micro leading-4 text-fg-3 font-mono" : ""}`}>
				<svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor"
					strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-danger">
					<path d="M3 1.7h10M3 14.3h10M4.3 2v2.4C4.3 6 6 7 8 8c2 1 3.7 2 3.7 3.6V14M11.7 2v2.4C11.7 6 10 7 8 8c-2 1-3.7 2-3.7 3.6V14M6.5 12.2h3" />
				</svg>
				{showLabel && label}
			</span>
		</Tooltip>
	);
}
