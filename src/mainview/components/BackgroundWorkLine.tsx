import { useEffect, useState } from "react";
import { commandName } from "../../shared/background-command";
import type { ShownBackgroundWork } from "../background-work";
import { HarnessIcon } from "../harness/HarnessIcon";
import { formatDuration } from "../harness/tool-outcome";
import { useLocale, useT } from "../i18n";
import Tooltip from "./Tooltip";

const TICK_MS = 5_000;
const MINUTE_MS = 60_000;

function useElapsed({ elapsedMs = 0, receivedAt }: ShownBackgroundWork): string {
	const [locale] = useLocale();
	const [now, setNow] = useState(() => performance.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(performance.now()), TICK_MS);
		return () => clearInterval(timer);
	}, []);
	const ms = elapsedMs + Math.max(0, now - receivedAt);
	return formatDuration(ms < MINUTE_MS ? ms : ms - (ms % MINUTE_MS), locale, { whole: true });
}

/** Why a card is in Agent is Working with no turn running, or what still runs after it left. */
export default function BackgroundWorkLine({ work }: { work: ShownBackgroundWork }) {
	const t = useT();
	const elapsed = useElapsed(work);
	const { subagents, commands, command, title, released, coordinator } = work;
	const held = coordinator && !subagents && !commands ? t(coordinator.asked ? "task.coordinatorAsked" : "task.waitsForCoordinator", { seq: String(coordinator.seq) }) : null;
	const reason = held ?? (released ? t.plural("task.commandsStillRun", commands) : subagents && commands ? t("task.waitsForWork") : commands ? t.plural("task.waitsForCommands", commands) : t.plural("task.waitsForSubagents", subagents));
	return (
		<Tooltip content={command ?? reason} detail={t(held ? "task.waitsForCoordinatorHint" : released ? "task.commandsStillRunHint" : "task.waitsForWorkHint")}>
			<div className="flex min-w-0 basis-full flex-col gap-0.5 text-micro text-fg-2" data-testid="task-card-background-work">
				<span className="flex min-w-0 items-center gap-1">
					<HarnessIcon name={held ? "askBubble" : "terminal"} className="size-3 shrink-0" />
					<span className="min-w-0 truncate">{reason}</span>
					{command && <time className="shrink-0 tabular-nums text-fg-3">{elapsed}</time>}
				</span>
				{command && <span className={`min-w-0 truncate text-fg-3 ${title ? "" : "font-mono"}`}>{commandName({ title, command })}</span>}
			</div>
		</Tooltip>
	);
}
