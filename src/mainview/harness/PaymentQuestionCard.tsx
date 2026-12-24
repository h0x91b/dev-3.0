import { useId, useRef, useState } from "react";
import type { HarnessComposerState, HarnessPaymentQuestion } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { api } from "../rpc";
import { DecisionIcon, DOCKED_ACTIONS, DOCKED_CARD, DOCKED_EYEBROW, PAYMENT_DECISION } from "./DecisionDock";
import { StoredAccountName } from "./HarnessAccountName";
import { ACCOUNT_SLOT, withAccount } from "./HarnessRoutes";
import { openAccountPicker } from "./open-composer-menu";
import { TOUCH_TARGET } from "./touch-target";

const CONTROL = `min-h-9 text-sm ${TOUCH_TARGET}`;

/**
 * An API key would now pay for a chat the user gave to a subscription: nothing goes out until they allow it here, sign
 * in again or pick another account. No choice is the main one, as one of them costs money. A no keeps the card, now
 * with the ways out.
 */
export function PaymentQuestionCard({ projectId, taskId, question, otherAccounts, onAnswered, onSignIn }: { projectId: string; taskId: string; question: HarnessPaymentQuestion; otherAccounts: boolean; onAnswered: (composer: HarnessComposerState) => void; onSignIn: () => void }) {
	const t = useT();
	const id = useId();
	const [error, setError] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const inFlight = useRef(false);

	const answer = async (useKey: boolean) => {
		if (inFlight.current) return;
		inFlight.current = true;
		setSending(true);
		setError(null);
		try {
			onAnswered(await api.request.answerHarnessPayment({ projectId, taskId, accountId: question.accountId, provider: question.provider, useKey }));
		} catch (err) {
			setError(t("harness.sendFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	};

	const body = question.declined ? "harness.paymentDeclinedBody" : question.wasSubscription ? "harness.paymentBody" : "harness.paymentUnknownBody";
	const allow = (
		<button type="button" disabled={sending} onClick={() => void answer(true)} className={CONTROL} data-testid="harness-payment-allow">
			{t("harness.paymentUseKey")}
		</button>
	);
	return (
		<section className={`dev3-ui card ${DOCKED_CARD}`} aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`} data-testid="harness-payment" data-declined={question.declined || undefined}>
			<p className={`flex items-center gap-1.5 ${DOCKED_EYEBROW}`}>
				<DecisionIcon decisionKey={PAYMENT_DECISION} />
				{t("harness.paymentKind")}
			</p>
			<h4 id={`${id}-title`} className="mt-1 text-sm font-semibold text-fg text-balance">{t(question.declined ? "harness.paymentDeclinedHeading" : "harness.paymentHeading")}</h4>
			<p id={`${id}-body`} className="mt-1 break-words text-sm text-fg-2 text-pretty">{withAccount(t(body, { account: ACCOUNT_SLOT }), <StoredAccountName accountId={question.accountId} stored={question.label} provider={question.provider} />)}</p>
			{error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
			<div className={`mt-2 flex flex-wrap items-center gap-2 ${DOCKED_ACTIONS}`}>
				{question.declined ? (
					<>
						<button type="button" onClick={onSignIn} className={`primary ${CONTROL}`}>{t("harness.paymentSignIn")}</button>
						{otherAccounts && <button type="button" onClick={() => openAccountPicker(taskId)} className={CONTROL}>{t("harness.paymentOtherAccount")}</button>}
						{allow}
					</>
				) : (
					<>
						{allow}
						<button type="button" disabled={sending} onClick={() => void answer(false)} className={CONTROL} data-testid="harness-payment-refuse">{t("harness.paymentRefuse")}</button>
					</>
				)}
			</div>
		</section>
	);
}
