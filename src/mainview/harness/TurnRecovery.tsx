import { useEffect, useRef, useState } from "react";
import { isRestartHeld } from "../../shared/restart-wait";
import type { HarnessModelRef, HarnessRecovery, HarnessRunAccount } from "../../shared/harness-conversation";
import { RunAccountName } from "./HarnessAccountName";
import { providerFailureDetails } from "../../shared/harness-provider-failure";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { bedrockGeoLabel } from "../utils/bedrock-geo";
import { AwsSignInActions, AwsSignInStatus, useAwsSignIn } from "./AwsSignIn";
import { HARNESS_MEASURE } from "./column";
import { goOnAfterSignIn, ownChatgptSignIn } from "./BorrowedSignIn";
import { HarnessIcon } from "./HarnessIcon";
import { useHarnessModels } from "./model-lists";
import { otherModelRegions } from "./model-routes";
import { providerFailureHint, providerFailureTitle } from "./provider-failure";
import { TOUCH_TARGET } from "./touch-target";
import { useHarnessSignIn } from "./use-harness-sign-in";

const titles = {
	interrupted: "harness.interrupted",
	shutdown: "harness.closedDuringReply",
	worker: "harness.workerStopped",
	provider: "harness.connectionFailed",
	failed: "harness.failedReply",
	auth: "harness.accountRejected",
	rejected: "harness.requestRejected",
} as const;

/** Every other region is one click further, in the model settings under the message box. */
const MAX_REGIONS_OFFERED = 2;

interface Props {
	projectId: string;
	taskId: string;
	recovery: HarnessRecovery;
	blocked: boolean;
	signedIn: boolean;
	refresh: () => Promise<void>;
	focusComposer: () => void;
	/** The account the failed run was sent on. */
	account?: HarnessRunAccount | null;
	openAccounts: () => void;
	/** The retry went to `model` in place of what the failed run ran on; `isDefault`: that was its account's default. */
	onMoved?: (from: NonNullable<HarnessRecovery["ranOn"]> & { isDefault: boolean }, model: HarnessModelRef) => Promise<void>;
}

export function TurnRecovery({ projectId, taskId, recovery, blocked, signedIn, refresh, focusComposer, account, openAccounts, onMoved }: Props) {
	const t = useT();
	const [locale] = useLocale();
	const sending = useRef(false);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState("");
	const { reason, runId, action, retries, failure: cause, nothingRan, kept, hungTwice, goesOn } = recovery;
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1_500);
		return () => clearTimeout(timer);
	}, [copied]);
	const awsSession = cause?.session === "aws-sso";
	const aws = useAwsSignIn({ projectId, taskId, runId }, awsSession);
	// The host takes such a run up again after the sign-in, one it never stored (no `goesOn`) included; "send it again" would double it.
	const resumes = awsSession && action === "retry";
	const aboutAccount = cause && ["sign-in", "account-changed", "access"].includes(cause.kind);
	const hint = () => {
		if (failure) return failure;
		// A borrowed sign-in that ended says all of it in one sentence: the work goes on after the sign-in.
		if (resumes || (cause?.borrowed && !signedIn)) return "";
		if (goesOn) return t("harness.retryGoesOn");
		if (hungTwice) return t("harness.hungTwice");
		if (kept) return t("harness.messageKept");
		if (action === "review") return nothingRan ? t("harness.nothingRan") : t("harness.reviewBeforeRetry");
		if (cause) return "";
		if (reason === "auth") return t("harness.retrySignIn");
		if (reason === "rejected") return t("harness.checkRequest");
		if (retries >= 3) return t("harness.retriesExhausted");
		return t("harness.retryHint");
	};
	const next = hint();
	// An organization can refuse one region and allow the next: only the user moves there, as AWS bills each its own way.
	const refusedRegion = cause?.kind === "access" && cause.provider === "amazon-bedrock" && action === "retry" ? recovery.ranOn : undefined;
	const listed = useHarnessModels(refusedRegion?.accountId ?? null);
	const regions = refusedRegion && listed ? otherModelRegions(listed, refusedRegion.model).slice(0, MAX_REGIONS_OFFERED) : [];
	const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => setFailure(t("harness.copyFailed")));
	const recover = async (model?: HarnessModelRef) => {
		if (sending.current || blocked) return;
		if (!signedIn) return setFailure(t("harness.retrySignIn"));
		if (action === "review") return focusComposer();
		sending.current = true;
		setBusy(true);
		setFailure("");
		// A lost RPC response does not tell us whether the host started the turn. Reconcile without resending.
		const answer: { retried: boolean; error?: unknown } = await api.request.retryHarnessTurn({ projectId, taskId, runId, ...(model ? { model } : {}) }).catch((error) => ({ retried: false, error }));
		// Only a retry that started moves the next message: one that did not leaves everything as it was.
		if (answer.retried && model && refusedRegion) {
			const isDefault = !!listed?.some((option) => option.isDefault && option.provider === refusedRegion.model.provider && option.id === refusedRegion.model.id);
			await onMoved?.({ ...refusedRegion, isDefault }, model).catch((error) => toast.error(t("harness.modelChangeFailed", { error: String((error as Error)?.message ?? error) })));
		}
		if (mounted.current) {
			if (!answer.retried) setFailure(isRestartHeld(answer.error) ? t("harness.restartHeld") : t("harness.retryUnavailable"));
			await refresh();
			sending.current = false;
			setBusy(false);
		}
	};
	const signIn = useHarnessSignIn();
	const replaceBorrowed = () => account && signIn.open({ id: account.accountId, label: account.label }, ownChatgptSignIn(async () => {
		const went = await goOnAfterSignIn({ projectId, taskId, ...(action === "retry" ? { retryRunId: runId } : {}), goOn: t("harness.goOn") }).catch(() => false);
		if (!went && mounted.current) setFailure(t("harness.retryUnavailable"));
		await refresh();
	}));
	// Codex may have renewed its sign-in meanwhile, or the user signed in elsewhere: then a retry is all it takes.
	const needsOwn = !!cause?.borrowed && !!account && !signedIn;
	return (
		<div role="alert" className={`${HARNESS_MEASURE} flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border-s-[3px] border-danger bg-danger/[0.08] px-3 py-3 text-sm text-fg`} data-testid="harness-interrupted">
			<div className="flex min-w-0 flex-[1_1_16rem] items-start gap-2">
				<HarnessIcon name="triangle-alert" className="mt-0.5 size-4 shrink-0 text-danger-strong" />
				<div className="space-y-0.5 text-pretty">
					<h3 className="font-semibold">{cause ? providerFailureTitle(t, cause) : t(titles[reason])}</h3>
					{cause && <p>{resumes ? t("harness.awsSessionHint") : providerFailureHint(t, locale, cause)}</p>}
					{next && <p>{next}</p>}
					{awsSession && <AwsSignInStatus state={aws.state} />}
					{aboutAccount && account && !needsOwn && <p className="text-fg-2">{t("harness.failureAccount")} <RunAccountName run={account} /></p>}
				</div>
			</div>
			<div className="dev3-ui flex flex-wrap items-center gap-2">
				{awsSession && <AwsSignInActions signIn={aws} blocked={blocked} />}
				{needsOwn && <button type="button" className={`primary ${TOUCH_TARGET}`} disabled={blocked} onClick={replaceBorrowed} data-testid="harness-replace-borrowed">{t("harness.borrowedSignIn")}</button>}
				{!needsOwn && <button type="button" className={`${awsSession ? "ghost " : ""}${TOUCH_TARGET}`} disabled={blocked || busy} onClick={() => void recover()}>
					{action === "review" ? t("harness.writeFollowUp") : t("harness.retryTurn")}
				</button>}
				{regions.map(({ geo, model }) => (
					<button key={model.id} type="button" className={TOUCH_TARGET} disabled={blocked || busy} onClick={() => void recover({ provider: model.provider, id: model.id })}>
						{t("harness.failureTryRegion", { region: bedrockGeoLabel(geo) })}
					</button>
				))}
				{aboutAccount && cause.kind !== "access" && !awsSession && !needsOwn && <button type="button" className={TOUCH_TARGET} onClick={openAccounts}>{t("harness.openAccounts")}</button>}
				{cause && <button type="button" className={`ghost ${TOUCH_TARGET}`} onClick={() => copy(providerFailureDetails(cause))}>{copied ? t("harness.copied") : t("harness.failureCopy")}</button>}
			</div>
			{signIn.modal}
		</div>
	);
}
