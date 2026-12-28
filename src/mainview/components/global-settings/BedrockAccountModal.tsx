import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BedrockAccount } from "../../../shared/bedrock-accounts";
import { HarnessIcon } from "../../harness/HarnessIcon";
import type { TFunction } from "../../i18n";
import { api } from "../../rpc";
import { toast } from "../../toast";
import { registerOverlayLayer } from "../../utils/overlay-layers";
import { useFocusTrap } from "../../utils/useFocusTrap";
import AwsProfileForm from "./AwsProfileForm";
import { errorText } from "./sign-in-form";

/** Adds one Amazon Bedrock account from a profile in the AWS files: no key is asked for or stored. */
export default function BedrockAccountModal({ onAdded, onClose, t }: { onAdded: (account: BedrockAccount) => void; onClose: () => void; t: TFunction }) {
	const [busy, setBusy] = useState(false);
	const trapRef = useFocusTrap<HTMLDivElement>();
	const closeRef = useRef(onClose);
	closeRef.current = onClose;
	useEffect(() => {
		const el = trapRef.current;
		return el ? registerOverlayLayer(el, () => closeRef.current()) : undefined;
	}, [trapRef]);

	async function add(awsProfile: string, env: Record<string, string>, name: string) {
		setBusy(true);
		try {
			onAdded(await api.request.addBedrockAccount({ awsProfile, env, name }));
		} catch (err) {
			toast.error(errorText(err), { source: "settings" });
			setBusy(false);
		}
	}

	return createPortal(
		<div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 glass-scrim p-4" data-testid="bedrock-account-modal">
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="bedrock-account-title"
				tabIndex={-1}
				className="dev3-ui glass-dialog border border-edge rounded-2xl shadow-2xl w-[36rem] max-w-full max-h-full flex flex-col outline-none"
			>
				<div className="flex items-start justify-between gap-4 px-6 pt-5 pb-1">
					<h2 id="bedrock-account-title" className="text-fg text-base font-semibold text-balance min-w-0">{t("bedrockAccounts.addTitle")}</h2>
					<button type="button" onClick={onClose} aria-label={t("harnessSignIn.close")} className="ghost p-1.5 -mr-1.5 shrink-0 text-fg-muted">
						<HarnessIcon name="circle-x" className="size-5" />
					</button>
				</div>
				<div className="px-6 pb-5 space-y-4 overflow-y-auto min-h-0">
					<p className="text-fg-2 text-sm text-pretty">{t("bedrockAccounts.addBody")}</p>
					<AwsProfileForm named busy={busy} submitLabel={t("bedrockAccounts.add")} onAnswer={(profile, env, name) => void add(profile, env, name)} t={t} />
				</div>
			</div>
		</div>,
		document.body,
	);
}
