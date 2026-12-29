import { useRef, useState } from "react";
import { plainRefs } from "../../shared/task-refs";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { HarnessIcon } from "./HarnessIcon";
import { SMALL_ACTION } from "./small-action";

/** Stops what runs beside the conversation. What it says next comes from the host's list. */
function StopButton({ stop, stopping, compact = false, word, label, hint, finished, testId }: { stop: () => Promise<{ stopped: number }>; stopping: boolean; compact?: boolean; word: string; label?: (busy: boolean) => string; /** What it stops, where its name alone may be wrong. */ hint?: string; finished: string; testId: string }) {
	const t = useT();
	const sent = useRef(false);
	const [asked, setAsked] = useState(false);
	const busy = stopping || asked;
	const onClick = async () => {
		if (busy || sent.current) return;
		sent.current = true;
		setAsked(true);
		try {
			const { stopped } = await stop();
			if (stopped === 0) toast.info(finished);
		} catch (error) {
			toast.error(t("harnessSubagent.stopFailed", { error: String((error as Error)?.message ?? error) }));
		}
		sent.current = false;
		setAsked(false);
	};
	const shown = busy ? t("harnessSubagent.stopping") : word;
	return (
		<button
			type="button"
			className={SMALL_ACTION}
			aria-disabled={busy || undefined}
			aria-label={label?.(busy)}
			title={hint ? `${shown}\n${hint}` : compact ? shown : undefined}
			// The draft keeps the caret: stopping one of them is no reason to leave the message box.
			onMouseDown={(event) => event.preventDefault()}
			onClick={() => void onClick()}
			data-testid={testId}
		>
			<HarnessIcon name="circle-stop" className="size-3.5 shrink-0" />
			<span className={compact ? "hidden [@container(min-width:34rem)]:inline" : undefined}>{shown}</span>
		</button>
	);
}

interface ChatIds {
	projectId: string;
	taskId: string;
}

export function StopSubagentButton({ projectId, taskId, subagentId, label, stopping, compact }: ChatIds & { subagentId: string; label: string; stopping: boolean; compact?: boolean }) {
	const t = useT();
	return (
		<StopButton
			stop={() => api.request.stopHarnessSubagent({ projectId, taskId, subagentId })}
			stopping={stopping} compact={compact} word={t("harnessSubagent.stop")} finished={t("harnessSubagent.stopFinished")} testId="harness-subagent-stop"
			label={(busy) => t(busy ? "harnessSubagent.stoppingLabel" : "harnessSubagent.stopLabel", { label: plainRefs(label) })}
		/>
	);
}

export function StopCommandButton({ projectId, taskId, commandId, name, command, stopping, compact }: ChatIds & { commandId: string; name: string; command: string; stopping: boolean; compact?: boolean }) {
	const t = useT();
	return (
		<StopButton
			stop={() => api.request.stopHarnessCommand({ projectId, taskId, commandId })}
			stopping={stopping} compact={compact} word={t("harnessSubagent.stop")} finished={t("harnessCommand.stopFinished")} testId="harness-command-stop"
			label={(busy) => t(busy ? "harnessCommand.stoppingLabel" : "harnessCommand.stopLabel", { command: name })}
			hint={command}
		/>
	);
}

/** Every subagent and every background command the panel lists. */
export function StopAllButton({ projectId, taskId, subagents, commands, stopping }: ChatIds & { subagents: boolean; commands: boolean; stopping: boolean }) {
	const t = useT();
	const stop = async () => {
		const reached = await Promise.all([...(subagents ? [api.request.stopHarnessSubagent({ projectId, taskId })] : []), ...(commands ? [api.request.stopHarnessCommand({ projectId, taskId })] : [])]);
		return { stopped: reached.reduce((sum, { stopped }) => sum + stopped, 0) };
	};
	return <StopButton stop={stop} stopping={stopping} word={t(commands ? "harnessCommand.stopAll" : "harnessSubagent.stopAll")} finished={t("harnessCommand.allFinished")} testId="harness-subagent-stop-all" />;
}
