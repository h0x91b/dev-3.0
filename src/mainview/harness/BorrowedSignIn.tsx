import { type BorrowedSignIn, borrowMinutesLeft } from "../../shared/harness-accounts";
import type { NamedAccount } from "../../shared/harness-account-label";
import { useNow } from "../hooks/useNow";
import { useT } from "../i18n";
import { api } from "../rpc";
import { sendOnce } from "./send-delivery";
import { TOUCH_TARGET } from "./touch-target";
import { type SignInOptions, useHarnessSignIn } from "./use-harness-sign-in";

/** dev3's own sign-in on the provider the borrowed one was for: the chat's model and account stay as they are. */
export const ownChatgptSignIn = (onSucceeded: () => void | Promise<void> = () => {}): SignInOptions => ({ startWith: { provider: "openai-codex", method: "oauth" }, onSucceeded });

interface StoppedRun {
	projectId: string;
	taskId: string;
	/** Its message can be sent again as it is; otherwise the agent is told to go on. */
	retryRunId?: string;
	goOn: string;
}

/** Takes up again what stopped on a sign-in that has just been replaced. False: nothing was started. */
export async function goOnAfterSignIn({ projectId, taskId, retryRunId, goOn }: StoppedRun): Promise<boolean> {
	if (retryRunId) return (await api.request.retryHarnessTurn({ projectId, taskId, runId: retryRunId })).retried;
	await sendOnce({ projectId, taskId }, (sendId) => api.request.sendHarnessMessage({ projectId, taskId, text: goOn, sendId }));
	return true;
}

/** Said above the message box before a sign-in borrowed from Codex ends, and once it has; nothing while it has time left. */
export function BorrowedSignInNotice({ account, borrowed }: { account: NamedAccount & { id: string }; borrowed: BorrowedSignIn }) {
	const t = useT();
	const signIn = useHarnessSignIn();
	const now = useNow(30_000);
	const minutes = borrowMinutesLeft(borrowed, now);
	const ended = !borrowed.endsAt || borrowed.endsAt <= now;
	if (!ended && minutes === null) return signIn.modal;
	return (
		<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-2" data-testid="harness-borrowed-notice">
			<span className="min-w-0 flex-[1_1_16rem] text-pretty">{ended || minutes === null ? `${t("harness.borrowedEnded")}. ${t("harness.borrowedEndedHint")}` : t("harness.borrowedSoon", { minutes })}</span>
			<button type="button" className={`px-2.5 py-1 text-xs ${ended ? "primary " : ""}${TOUCH_TARGET}`} onClick={() => signIn.open(account, ownChatgptSignIn())}>{t("harness.borrowedSignIn")}</button>
			{signIn.modal}
		</div>
	);
}
