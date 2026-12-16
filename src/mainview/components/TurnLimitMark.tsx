import type { Task } from "../../shared/types";
import { useSharedNow } from "../hooks/useNow";
import { useT } from "../i18n";
import Tooltip from "./Tooltip";

export default function TurnLimitMark({ limit, inline = false, id }: { limit: NonNullable<Task["turnLimit"]>; inline?: boolean; id?: string }) {
	const t = useT();
	const now = useSharedNow();
	const reset = limit.resetsAt && limit.resetsAt > now ? new Date(limit.resetsAt) : null;
	const time = reset?.toTimeString().slice(0, 5);
	const label = reset && time
		? t("task.limitUntil", { time: reset.toDateString() === new Date(now).toDateString()
			? time : `${reset.getDate()}.${reset.getMonth() + 1} ${time}` })
		: t("task.limit");
	return (
		<Tooltip content={label}>
			<span id={id} role="img" aria-label={label} className="inline-flex shrink-0 items-center gap-1.5">
				<svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor"
					strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" className="text-danger">
					<path d="M3 1.7h10M3 14.3h10M4.3 2v2.4C4.3 6 6 7 8 8c2 1 3.7 2 3.7 3.6V14M11.7 2v2.4C11.7 6 10 7 8 8c-2 1-3.7 2-3.7 3.6V14M6.5 12.2h3" />
				</svg>
				{inline && label}
			</span>
		</Tooltip>
	);
}
