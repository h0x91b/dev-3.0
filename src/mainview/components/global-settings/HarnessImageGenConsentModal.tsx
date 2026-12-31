import { useEffect, useRef } from "react";
import { type HarnessImageGenAccount, IMAGE_GEN_PROVIDER } from "../../../shared/image-gen";
import HarnessAccountName from "../../harness/HarnessAccountName";
import { useT } from "../../i18n";
import { useEscapeClaim } from "../../hooks/useEscapeClaim";
import { useFocusTrap } from "../../utils/useFocusTrap";

const PRESS = "transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";

/** What turning image generation on means: a second provider gets content of every chat that uses it. Cancel holds the focus. */
export default function HarnessImageGenConsentModal({ account, onCancel, onConfirm }: { account: HarnessImageGenAccount; onCancel: () => void; onConfirm: () => void }) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeClaim();
	const cancelRef = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		cancelRef.current?.focus();
	}, []);
	return (
		<div
			className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 glass-scrim p-4"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) onCancel();
			}}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				data-confirm-panel
				aria-labelledby="harness-image-gen-title"
				aria-describedby="harness-image-gen-intro"
				tabIndex={-1}
				data-testid="harness-image-gen-consent"
				onKeyDown={(event) => {
					if (event.key !== "Escape") return;
					event.stopPropagation();
					onCancel();
				}}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[32rem] max-w-full max-h-[calc(100vh-2rem)] overflow-y-auto p-6 space-y-4 outline-none"
			>
				<h2 id="harness-image-gen-title" className="text-fg text-lg font-semibold text-balance">{t("imageGen.consent.title")}</h2>
				<dl className="rounded-xl bg-elevated px-3.5 py-3 space-y-2.5 text-sm">
					<div>
						<dt className="text-fg-3 text-xs">{t("imageGen.consent.account")}</dt>
						<dd className="text-fg break-words"><HarnessAccountName account={account} provider={IMAGE_GEN_PROVIDER} /></dd>
						{account.workspace && <dd className="text-warning-strong">{t("imageGen.setting.workspace")}</dd>}
					</div>
					<div>
						<dt className="text-fg-3 text-xs">{t("imageGen.consent.sends")}</dt>
						<dd className="text-fg-2 text-pretty">{t("imageGen.consent.sendsText")}</dd>
					</div>
				</dl>
				<p id="harness-image-gen-intro" className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-warning-strong text-sm text-pretty">{t("imageGen.consent.intro")}</p>
				<div className="flex flex-wrap justify-end gap-2 pt-1">
					<button ref={cancelRef} type="button" onClick={onCancel} data-testid="harness-image-gen-cancel" className={`px-4 py-2 text-sm rounded-lg text-fg-2 border border-edge hover:text-fg hover:bg-elevated-hover ${PRESS}`}>{t("imageGen.consent.cancel")}</button>
					<button type="button" onClick={onConfirm} data-testid="harness-image-gen-confirm" className={`px-4 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover ${PRESS}`}>{t("imageGen.consent.confirm")}</button>
				</div>
			</div>
		</div>
	);
}
