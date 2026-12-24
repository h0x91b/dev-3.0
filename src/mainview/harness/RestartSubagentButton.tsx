import { createContext, useContext, useRef, useState } from "react";
import { plainRefs } from "../../shared/task-refs";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { HarnessIcon } from "./HarnessIcon";
import { SMALL_ACTION } from "./small-action";

/** The finished subagents of the chat the user already pressed Restart on, as the host has it: once is enough. */
export const RestartedSubagentsContext = createContext<readonly string[]>([]);

/** Asks the agent to look at a failed subagent's work again. It starts nothing itself: part of the work may be done. */
export function RestartSubagentButton({ projectId, taskId, subagentId, label }: { projectId: string; taskId: string; subagentId: string; label: string }) {
	const t = useT();
	const asked = useContext(RestartedSubagentsContext).includes(subagentId);
	const sent = useRef(false);
	const [sending, setSending] = useState(false);
	const busy = asked || sending;
	const restart = async () => {
		if (busy || sent.current) return;
		sent.current = true;
		setSending(true);
		try {
			const { restarted } = await api.request.restartHarnessSubagent({ projectId, taskId, subagentId });
			if (!restarted) toast.info(t("subagentRoles.restartAlready"));
		} catch (error) {
			toast.error(t("subagentRoles.restartFailed", { error: String((error as Error)?.message ?? error) }));
		}
		sent.current = false;
		setSending(false);
	};
	return (
		<button
			type="button"
			className={SMALL_ACTION}
			aria-disabled={busy || undefined}
			aria-label={t(asked ? "subagentRoles.restartSentLabel" : "subagentRoles.restartLabel", { label: plainRefs(label) })}
			title={asked ? undefined : t("subagentRoles.restartHint")}
			onMouseDown={(event) => event.preventDefault()}
			onClick={() => void restart()}
			data-testid="harness-subagent-restart-button"
		>
			<HarnessIcon name={asked ? "circle-check" : "refresh-cw"} className="size-3.5 shrink-0" />
			{t(asked ? "subagentRoles.restartSent" : "subagentRoles.restart")}
		</button>
	);
}
