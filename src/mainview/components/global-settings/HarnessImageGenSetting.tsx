import { useEffect, useRef, useState } from "react";
import { type HarnessImageGenAccount, type HarnessImageGenView, IMAGE_GEN_PROVIDER } from "../../../shared/image-gen";
import HarnessAccountName, { accountDetail } from "../../harness/HarnessAccountName";
import { accountOrdinal } from "../../harness/model-routes";
import type { TFunction, TranslationKey } from "../../i18n";
import { api } from "../../rpc";
import { toast } from "../../toast";
import { handleRadioGroupKeys } from "../../utils/radioGroupKeys";
import HarnessImageGenConsentModal from "./HarnessImageGenConsentModal";
import SettingsEntry from "./SettingsEntry";
import SettingsToggle from "./SettingsToggle";

const UNUSABLE = {
	"no-subscription": "imageGen.setting.noSubscription",
	"other-sign-in": "imageGen.setting.otherSignIn",
	"free-plan": "imageGen.setting.freePlan",
	government: "imageGen.setting.government",
	"signed-out": "imageGen.setting.signedOut",
} as const satisfies Record<NonNullable<HarnessImageGenAccount["unusable"]>, TranslationKey>;

/**
 * Image generation on the user's own ChatGPT subscription: on until the user turns it off. The first usable account is suggested
 * and stored by the first image or the user's own act; picking another while it is on asks first, since the content goes there.
 */
export default function HarnessImageGenSetting({ t }: { t: TFunction }) {
	const [view, setView] = useState<HarnessImageGenView | null>(null);
	/** The account shown as picked while the feature is off or its consent is open. */
	const [draft, setDraft] = useState<string | null>(null);
	const [asking, setAsking] = useState<string | null>(null);
	const radios = useRef<Record<string, HTMLButtonElement | null>>({});
	useEffect(() => {
		let gone = false;
		api.request.getHarnessImageGen({}).then((next) => !gone && setView(next), () => {});
		return () => {
			gone = true;
		};
	}, []);
	if (!view) return null;
	const usable = view.accounts.filter((account) => !account.unusable);
	const selected = draft ?? view.selectedId;
	const picked = usable.find((account) => account.id === selected);
	const save = async (enabled: boolean, accountId: string | null) => {
		try {
			setView(await api.request.setHarnessImageGen({ enabled, accountId }));
			setDraft(null);
		} catch (error) {
			toast.error(t("imageGen.setting.failed", { error: String((error as Error)?.message ?? error) }));
		}
	};
	const choose = (id: string) => {
		if (id === selected) return;
		if (view.enabled) return setAsking(id);
		setDraft(id);
		void save(false, id);
	};
	const asked = view.accounts.find((account) => account.id === asking);
	return (
		<SettingsEntry anchor="harness-image-gen">
			<div data-testid="harness-image-gen">
				<p className="block text-fg text-sm font-semibold mb-2">{t("imageGen.setting.title")}</p>
				<p className="text-fg-3 text-sm mb-3 text-pretty">{t("imageGen.setting.desc")}</p>
				<SettingsToggle
					checked={view.enabled}
					disabled={!view.enabled && !picked}
					ariaLabel={t("imageGen.setting.title")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() => (view.enabled ? void save(false, view.explicit ? view.selectedId : null) : picked && setAsking(picked.id))}
				/>
				{view.lost && <p role="alert" className="mt-3 text-sm text-warning-strong" data-testid="harness-image-gen-lost">{t("imageGen.setting.lost")}</p>}
				{usable.length === 0 && <p className="mt-3 text-sm text-fg-3" data-testid="harness-image-gen-none">{t("imageGen.setting.none")}</p>}
				{view.accounts.length > 0 && (
					<div
						role="radiogroup"
						aria-label={t("imageGen.setting.account")}
						className="mt-3 grid gap-2 sm:grid-cols-2"
						onKeyDown={(event) => handleRadioGroupKeys(event, usable.map((account) => account.id), selected ?? "", (id) => {
							choose(id);
							radios.current[id]?.focus();
						})}
					>
						{view.accounts.map((account) => {
							const active = account.id === picked?.id;
							const provider = account.unusable === "no-subscription" ? null : IMAGE_GEN_PROVIDER;
							const ownName = accountDetail(t, account, provider);
							const note = account.unusable ? t(UNUSABLE[account.unusable]) : active && !view.explicit ? t("imageGen.setting.preselected") : null;
							return (
								<button
									key={account.id}
									type="button"
									role="radio"
									aria-checked={active}
									aria-disabled={account.unusable ? true : undefined}
									tabIndex={active || (!picked && account.id === usable[0]?.id) ? 0 : -1}
									ref={(element) => {
										radios.current[account.id] = element;
									}}
									data-testid={`harness-image-gen-account-${account.id}`}
									onClick={() => !account.unusable && choose(account.id)}
									className={`flex min-w-0 items-start gap-3 p-3 rounded-xl border-2 transition-colors text-left aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${active ? "border-accent" : "border-edge hover:border-edge-active aria-disabled:hover:border-edge"}`}
								>
									<span aria-hidden="true" className={`w-4 h-4 mt-0.5 rounded-full border-2 flex items-center justify-center shrink-0 ${active ? "border-accent" : "border-edge-active"}`}>
										{active ? <span className="w-2 h-2 rounded-full bg-accent" /> : null}
									</span>
									<span className="min-w-0">
										<span className="block text-fg text-sm font-semibold [overflow-wrap:anywhere]"><HarnessAccountName account={account} provider={provider} ordinal={accountOrdinal(view.accounts, account, provider)} ownName={false} /></span>
										{ownName && <span className="block truncate text-fg-3 text-xs streamer-private">{ownName}</span>}
										{note && <span className="block text-fg-3 text-xs mt-0.5">{note}</span>}
										{account.workspace && <span className="block text-warning-strong text-xs mt-0.5">{t("imageGen.setting.workspace")}</span>}
									</span>
								</button>
							);
						})}
					</div>
				)}
			</div>
			{asked && (
				<HarnessImageGenConsentModal
					account={asked}
					onCancel={() => setAsking(null)}
					onConfirm={() => {
						setAsking(null);
						void save(true, asked.id);
					}}
				/>
			)}
		</SettingsEntry>
	);
}
