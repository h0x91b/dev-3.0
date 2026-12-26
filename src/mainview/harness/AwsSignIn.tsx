import { useCallback, useEffect, useRef, useState } from "react";
import type { AwsSignInError, AwsSignInState } from "../../shared/aws-sign-in";
import { type TranslationKey, useT } from "../i18n";
import { api } from "../rpc";
import { isRemote } from "../utils/platform";
import { TOUCH_TARGET } from "./touch-target";

interface Run {
	projectId: string;
	taskId: string;
	runId: string;
}

const ERRORS: Record<AwsSignInError, TranslationKey> = {
	"no-cli": "harness.awsNoCli",
	"no-sso-profile": "harness.awsNoProfile",
	timeout: "harness.awsTimeout",
	failed: "harness.awsFailed",
};

export interface AwsSignIn {
	state: AwsSignInState | null;
	busy: boolean;
	start: () => void;
	cancel: () => void;
}

/** The AWS sign-in one failed reply waits for. It runs on the host, so every view of it and other chats on the session agree. */
export function useAwsSignIn({ projectId, taskId, runId }: Run, enabled: boolean): AwsSignIn {
	const [state, setState] = useState<AwsSignInState | null>(null);
	const [busy, setBusy] = useState(false);
	const reads = useRef(0);
	const read = useCallback(async (request: () => Promise<AwsSignInState | null>) => {
		const mine = ++reads.current;
		const next = await request();
		if (mine === reads.current) setState(next);
	}, []);
	useEffect(() => {
		if (!enabled) return;
		const refresh = () => void read(() => api.request.getAwsSignIn({ projectId, taskId, runId })).catch(() => {});
		refresh();
		window.addEventListener("rpc:awsSignInChanged", refresh);
		return () => {
			reads.current++;
			window.removeEventListener("rpc:awsSignInChanged", refresh);
		};
	}, [enabled, projectId, taskId, runId, read]);
	const act = (request: () => Promise<AwsSignInState | null>) => {
		setBusy(true);
		void read(request).catch(() => setState({ phase: "failed", error: "failed" })).finally(() => setBusy(false));
	};
	return {
		state,
		busy,
		start: () => act(() => api.request.startAwsSignIn({ projectId, taskId, runId, onHost: !isRemote() })),
		cancel: () => act(() => api.request.cancelAwsSignIn({ projectId, taskId, runId })),
	};
}

export function AwsSignInStatus({ state }: { state: AwsSignInState | null }) {
	const t = useT();
	if (!state) return null;
	if (state.phase === "failed") return <p>{t(ERRORS[state.error])}</p>;
	if (state.code) return <p>{t("harness.awsCode")} <code className="font-mono font-semibold streamer-private">{state.code}</code></p>;
	return <p>{t(state.onHost ? "harness.awsOnHost" : "harness.awsStarting")}</p>;
}

export function AwsSignInActions({ signIn: { state, busy, start, cancel }, blocked }: { signIn: AwsSignIn; blocked: boolean }) {
	const t = useT();
	if (state?.phase !== "running") {
		return <button type="button" className={`primary ${TOUCH_TARGET}`} disabled={blocked || busy} onClick={start} data-testid="harness-aws-sign-in">{t("harness.awsSignIn")}</button>;
	}
	// A page meant for the host's own browser answers to that computer alone: elsewhere the user asks for a code instead.
	const elsewhere = state.onHost && isRemote();
	return (
		<>
			{elsewhere && <button type="button" className={`primary ${TOUCH_TARGET}`} disabled={blocked || busy} onClick={start}>{t("harness.awsSignIn")}</button>}
			{state.url && !elsewhere && <a href={state.url} target="_blank" rel="noopener noreferrer" className={`button ${state.onHost ? "" : "primary"} ${TOUCH_TARGET}`} data-testid="harness-aws-open">{t("harness.awsOpenPage")}</a>}
			<button type="button" className={`ghost ${TOUCH_TARGET}`} disabled={busy} onClick={cancel}>{t("harness.awsCancel")}</button>
		</>
	);
}
