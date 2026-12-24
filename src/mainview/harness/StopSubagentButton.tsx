import { useRef, useState } from "react";
import { plainRefs } from "../../shared/task-refs";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { HarnessIcon } from "./HarnessIcon";
import { SMALL_ACTION } from "./small-action";

/** Stops one subagent, or with no `subagentId` every one of the chat. What it says next comes from the host's list. */
export function StopSubagentButton({ projectId, taskId, subagentId, label, stopping, compact = false }: { projectId: string; taskId: string; subagentId?: string; label?: string; stopping: boolean; compact?: boolean }) {
	const t = useT();
	const sent = useRef(false);
	const [asked, setAsked] = useState(false);
	const busy = stopping || asked;
	const stop = async () => {
		if (busy || sent.current) return;
		sent.current = true;
		setAsked(true);
		try {
			const { stopped } = await api.request.stopHarnessSubagent({ projectId, taskId, ...(subagentId ? { subagentId } : {}) });
			if (stopped === 0) toast.info(t("harnessSubagent.stopFinished"));
		} catch (error) {
			toast.error(t("harnessSubagent.stopFailed", { error: String((error as Error)?.message ?? error) }));
		}
		sent.current = false;
		setAsked(false);
	};
	const word = busy ? t("harnessSubagent.stopping") : subagentId ? t("harnessSubagent.stop") : t("harnessSubagent.stopAll");
	return (
		<button
			type="button"
			className={SMALL_ACTION}
			aria-disabled={busy || undefined}
			aria-label={subagentId ? t(busy ? "harnessSubagent.stoppingLabel" : "harnessSubagent.stopLabel", { label: plainRefs(label ?? "") }) : undefined}
			title={compact ? word : undefined}
			// The draft keeps the caret: stopping one subagent is no reason to leave the message box.
			onMouseDown={(event) => event.preventDefault()}
			onClick={() => void stop()}
			data-testid={subagentId ? "harness-subagent-stop" : "harness-subagent-stop-all"}
		>
			<HarnessIcon name="circle-stop" className="size-3.5 shrink-0" />
			<span className={compact ? "hidden [@container(min-width:34rem)]:inline" : undefined}>{word}</span>
		</button>
	);
}
