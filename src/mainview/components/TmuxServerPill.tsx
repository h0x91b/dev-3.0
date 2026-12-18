import { useCallback, useEffect, useState } from "react";
import type { TmuxServerNotice } from "../../shared/types";
import { confirm } from "../confirm";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { useT } from "../i18n";
import type { TranslationKey } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { STALE_TMUX_SERVER_MESSAGE, describeTmuxRestartImpact } from "../tmux-restart-impact";
import { TmuxServerAlertIcon } from "./HeaderIcons";
import Tooltip from "./Tooltip";

/** A remote tab stays open for days, and an update can replace the app under it at any time. */
export const TMUX_SERVER_CHECK_MS = 5 * 60_000;

function noticeMessage({ staleBinary, predatesLaunchd }: TmuxServerNotice): TranslationKey | null {
	if (staleBinary) return STALE_TMUX_SERVER_MESSAGE[staleBinary];
	return predatesLaunchd ? "terminal.legacyTmuxServer" : null;
}

/**
 * Header warning while the tmux server has lost, or can lose, folder access for every task
 * terminal. A state, not an event: re-checked on a timer and after a reconnect, gone once the
 * check clears. Never restarts on its own; a restart hibernates the live agents, then wakes them.
 * Icon-only at every width: it is rare, and the tooltip carries the words.
 * See decisions/2026/12/18/tmux-restart-restores-live-sessions.md.
 */
export default function TmuxServerPill({ narrow }: { narrow: boolean }) {
	const t = useT();
	const [message, setMessage] = useState<TranslationKey | null>(null);
	// Hibernating every agent first can take a while; a second click would restart under the wake-ups.
	const [busy, setBusy] = useState(false);

	const check = useCallback(() => {
		api.request
			.getTmuxServerNotice()
			.then((notice) => setMessage(noticeMessage(notice)))
			.catch((err) => console.error("Failed to check the tmux server:", err));
	}, []);

	useEffect(() => {
		check();
		// A background tab has nobody to warn; it catches up the moment it is shown again.
		const checkIfShown = () => {
			if (!document.hidden) check();
		};
		const timer = setInterval(checkIfShown, TMUX_SERVER_CHECK_MS);
		function onRpcStatus(e: Event) {
			if ((e as CustomEvent<{ state?: string }>).detail?.state === "connected") check();
		}
		window.addEventListener(RPC_STATUS_EVENT, onRpcStatus);
		document.addEventListener("visibilitychange", checkIfShown);
		return () => {
			clearInterval(timer);
			window.removeEventListener(RPC_STATUS_EVENT, onRpcStatus);
			document.removeEventListener("visibilitychange", checkIfShown);
		};
	}, [check]);

	if (!message) return null;
	const reason = message;

	async function restart() {
		const ok = await confirm({
			title: t("terminal.restartTerminalsTitle"),
			message: `${t(reason)}\n\n${t("terminal.restartTerminalsMessage")}`,
			confirmLabel: t("terminal.restartNow"),
			cancelLabel: t("terminal.restartLater"),
			danger: true,
			focusCancel: true,
			deferred: {
				pending: t("terminal.restartImpactPending"),
				promise: api.request.getTmuxRestartImpact().then((impact) => describeTmuxRestartImpact(impact, t)),
				unknown: t("terminal.restartImpactUnknown"),
				// The user decides on what is listed, so it must be on screen before Restart now works.
				gateConfirm: true,
				gateTimeoutMs: 5_000,
			},
		});
		if (!ok) return;
		setBusy(true);
		try {
			const { restoring } = await api.request.restartTmuxServer();
			if (restoring > 0) toast.info(t.plural("terminal.restartTerminalsRestoring", restoring), { source: "terminal" });
			else toast.success(t("terminal.restartTerminalsDone"), { source: "terminal" });
		} catch (err) {
			toast.error(t("terminal.restartTerminalsFailed", { error: String(err) }), { source: "terminal" });
		} finally {
			setBusy(false);
		}
		check();
	}

	return (
		<Tooltip content={t("terminal.restartTerminals")} detail={t(reason)}>
			<button
				type="button"
				onClick={() => void restart()}
				disabled={busy}
				aria-busy={busy}
				aria-label={`${t("terminal.restartTerminals")}: ${t(reason)}`}
				data-testid="tmux-server-pill"
				className={`header-anim flex shrink-0 items-center justify-center rounded-lg border border-warning/40 bg-warning/15 text-warning-strong transition-[background-color,transform] duration-150 ${busy ? "cursor-wait motion-safe:animate-pulse" : "hover:bg-warning/25 active:scale-[0.96]"} ${
					narrow ? "size-9" : "size-7"
				}`}
			>
				<TmuxServerAlertIcon className="size-[1.125rem] shrink-0" />
			</button>
		</Tooltip>
	);
}
