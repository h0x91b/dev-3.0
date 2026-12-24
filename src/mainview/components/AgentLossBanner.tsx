import { useEffect, useState } from "react";
import type { AgentLossCause, AgentLossNotice } from "../../shared/agent-loss";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { useT, type TranslationKey } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";

const CAUSE_KEYS: Record<AgentLossCause, TranslationKey> = {
	signal: "agentLoss.causeSignal",
	terminals: "agentLoss.causeTerminals",
	unknown: "agentLoss.causeUnknown",
};

const SHOWN_TASKS = 8;

/**
 * One notice for many agents that ended at once, with one action that resumes them all.
 * A state, not an event: it waits under the header until resumed, dismissed or no longer true,
 * so a user who was away still finds it. Never a dialog: nothing here may steal the keyboard.
 */
export default function AgentLossBanner() {
	const t = useT();
	const [notice, setNotice] = useState<AgentLossNotice | null>(null);
	const [sent, setSent] = useState(false);

	useEffect(() => {
		let revision = 0;
		const read = () => {
			const mine = ++revision;
			// A push that arrived meanwhile is newer than this answer.
			void Promise.resolve().then(() => api.request.getAgentLossNotice()).then((next) => {
				if (mine === revision) setNotice(next ?? null);
			}).catch(() => {});
		};
		const onChanged = (event: Event) => {
			revision++;
			setNotice((event as CustomEvent<{ notice: AgentLossNotice | null }>).detail.notice);
		};
		const onStatus = (event: Event) => {
			if ((event as CustomEvent<{ state?: string }>).detail?.state === "connected") read();
		};
		window.addEventListener("rpc:agentLossNotice", onChanged);
		window.addEventListener(RPC_STATUS_EVENT, onStatus);
		read();
		return () => {
			revision = -1;
			window.removeEventListener("rpc:agentLossNotice", onChanged);
			window.removeEventListener(RPC_STATUS_EVENT, onStatus);
		};
	}, []);

	if (!notice) return null;
	const { id, agents, cause } = notice;
	const busy = sent || notice.resuming;
	const names = agents.slice(0, SHOWN_TASKS).map((agent) => `#${agent.seqLabel}`).join(", ");

	async function resume() {
		setSent(true);
		try {
			await api.request.resumeLostAgents({ id });
		} catch (err) {
			toast.error(t("agentLoss.failed", { error: String(err) }));
		} finally {
			setSent(false);
		}
	}

	return (
		<div role="status" data-testid="agent-loss-banner" className="flex flex-wrap items-start gap-3 px-4 py-3 bg-glass-panel border-b border-edge text-sm">
			<span className="text-warning-strong mt-0.5 shrink-0" aria-hidden="true">⚠</span>
			<div className="flex-1 min-w-[14rem]">
				<span className="font-medium text-fg">{t.plural("agentLoss.title", agents.length)}</span>
				<span className="text-fg-2 ml-1.5">{t(CAUSE_KEYS[cause])} {t("agentLoss.saved")}</span>
				<div className="text-fg-3 text-xs mt-0.5 tabular-nums">{names}{agents.length > SHOWN_TASKS ? ` +${agents.length - SHOWN_TASKS}` : ""}</div>
			</div>
			<div className="flex items-center gap-2 shrink-0">
				<button
					type="button"
					onClick={() => void resume()}
					disabled={busy}
					aria-busy={busy}
					className="min-h-8 px-3 py-1 rounded-md bg-accent-fill text-white font-medium hover:bg-accent-fill-hover disabled:opacity-60 disabled:cursor-wait transition-[background-color,transform] active:scale-[0.96]"
				>
					{busy ? t("agentLoss.resuming") : t("agentLoss.resume")}
				</button>
				{!busy && (
					<button
						type="button"
						onClick={() => void api.request.dismissAgentLossNotice({ id }).catch(() => {})}
						className="min-h-8 px-3 py-1 rounded-md bg-elevated-hover text-fg-2 hover:text-fg transition-[color,transform] active:scale-[0.96]"
					>
						{t("agentLoss.dismiss")}
					</button>
				)}
			</div>
		</div>
	);
}
