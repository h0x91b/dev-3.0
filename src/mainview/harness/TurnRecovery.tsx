import { useEffect, useRef, useState } from "react";
import type { HarnessRecovery } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { api } from "../rpc";
import { TOUCH_TARGET } from "./touch-target";

const titles = {
	interrupted: "harness.interrupted",
	shutdown: "harness.closedDuringReply",
	worker: "harness.workerStopped",
	provider: "harness.connectionFailed",
	failed: "harness.failedReply",
} as const;

interface Props {
	projectId: string;
	taskId: string;
	recovery: HarnessRecovery;
	blocked: boolean;
	signedIn: boolean;
	refresh: () => Promise<void>;
	focusComposer: () => void;
}

export function TurnRecovery({ projectId, taskId, recovery, blocked, signedIn, refresh, focusComposer }: Props) {
	const t = useT();
	const sending = useRef(false);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState("");
	const { reason, runId, action, retries } = recovery;
	const retry = async () => {
		if (sending.current || blocked) return;
		if (!signedIn) return setFailure(t("harness.retrySignIn"));
		sending.current = true;
		setBusy(true);
		setFailure("");
		try {
			const { retried } = await api.request.retryHarnessTurn({ projectId, taskId, runId });
			if (!retried) setFailure(t("harness.retryUnavailable"));
		} catch {
			setFailure(t("harness.retryUnavailable"));
		} finally {
			if (mounted.current) await refresh();
			sending.current = false;
			setBusy(false);
		}
	};
	return (
		<div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border-s-[3px] border-danger bg-danger/[0.08] px-3 py-3 text-sm text-fg" data-testid="harness-interrupted">
			<div className="flex min-w-0 flex-[1_1_16rem] items-start gap-2">
				<svg className="mt-0.5 size-4 shrink-0 text-danger-strong" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8">
					<circle cx="10" cy="10" r="8" />
					<path strokeLinecap="round" d="M10 6v4.5m0 3.2v.1" />
				</svg>
				<div className="space-y-0.5 text-pretty">
					<h3 className="font-semibold">{t(titles[reason])}</h3>
					<p>{failure || (action === "review" ? t("harness.reviewBeforeRetry") : retries >= 3 ? t("harness.retriesExhausted") : t("harness.retryHint"))}</p>
				</div>
			</div>
			<div className="dev3-ui">
				<button type="button" className={TOUCH_TARGET} disabled={blocked || busy} onClick={action === "review" ? focusComposer : retry}>
					{action === "review" ? t("harness.writeFollowUp") : t("harness.retryTurn")}
				</button>
			</div>
		</div>
	);
}
