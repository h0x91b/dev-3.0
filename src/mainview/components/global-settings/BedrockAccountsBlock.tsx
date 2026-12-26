import { useRef, useState } from "react";
import { type BedrockAccount, BEDROCK_CLAUDE_AGENT_NAME, withBedrockClaude } from "../../../shared/bedrock-accounts";
import type { CodingAgent } from "../../../shared/types";
import { confirm } from "../../confirm";
import { useBedrockAccounts } from "../../hooks/useBedrockAccounts";
import type { TFunction } from "../../i18n";
import { api } from "../../rpc";
import { toast } from "../../toast";
import { randomUUID } from "../../uuid";
import BedrockAccountModal from "./BedrockAccountModal";
import { errorText } from "./sign-in-form";

const PRESS = "transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";

/** Settings → Accounts → Amazon Bedrock: one account for the terminal agents on Bedrock and for dev3 Agent. */
export default function BedrockAccountsBlock({ agents, onAgentsChange, t }: {
	agents: CodingAgent[];
	/** Settings saves its whole agent list, so an agent made here goes in through it. */
	onAgentsChange: (agents: CodingAgent[]) => void;
	t: TFunction;
}) {
	const { accounts, failed } = useBedrockAccounts();
	// The agents may change while the dialog is open: an older list would undo that change.
	const latestAgents = useRef(agents);
	latestAgents.current = agents;
	const [adding, setAdding] = useState(false);

	function added(account: BedrockAccount) {
		setAdding(false);
		const next = withBedrockClaude(latestAgents.current, account, randomUUID());
		if (next) onAgentsChange(next);
		toast.success(next ? t("bedrockAccounts.addedWithAgent", { agent: BEDROCK_CLAUDE_AGENT_NAME }) : t("bedrockAccounts.added"), { source: "settings" });
	}

	async function remove(account: BedrockAccount) {
		const ok = await confirm({
			title: t("harnessAccounts.removeTitle", { label: account.name }),
			personal: true,
			message: t("bedrockAccounts.removeBody"),
			confirmLabel: t("settings.accountsRemoveConfirmLabel"),
			danger: true,
		});
		if (!ok) return;
		try {
			await api.request.removeBedrockAccount({ accountId: account.id });
		} catch (err) {
			toast.error(errorText(err), { source: "settings" });
		}
	}

	return (
		<div className="bg-glass-card border border-edge rounded-xl p-4 space-y-2.5" data-testid="bedrock-accounts-block">
			<div className="flex items-center gap-2">
				<span className="text-fg text-sm font-semibold flex-1">{t("bedrockAccounts.title")}</span>
				<button type="button" onClick={() => setAdding(true)} className={`px-2.5 py-1 text-accent text-xs font-medium hover:bg-accent/10 rounded-lg ${PRESS}`} data-testid="bedrock-accounts-add">
					{t("bedrockAccounts.add")}
				</button>
			</div>
			<p className="text-fg-3 text-xs text-pretty">{t("bedrockAccounts.desc")}</p>
			{accounts && accounts.length > 0 ? (
				<ul className="space-y-1.5">
					{accounts.map((account) => (
						<li key={account.id} className="flex flex-wrap items-center gap-2.5 px-3 py-2 bg-glass-card border border-edge rounded-lg" data-testid="bedrock-account">
							<span className="min-w-0 text-fg text-sm font-medium truncate streamer-private">{account.name}</span>
							{account.name !== account.awsProfile && <span className="min-w-0 text-fg-3 text-xs truncate streamer-private">{account.awsProfile}</span>}
							{account.region && <span className="text-fg-3 text-xs tabular-nums">{account.region}</span>}
							<button
								type="button"
								onClick={() => void remove(account)}
								aria-label={t("settings.accountsRemoveFor", { label: account.name })}
								className={`ml-auto text-danger text-xs hover:bg-danger/10 px-1.5 py-0.5 rounded ${PRESS}`}
							>
								{t("settings.accountsRemove")}
							</button>
						</li>
					))}
				</ul>
			) : (
				!failed && <p className="text-fg-muted text-xs">{accounts ? t("bedrockAccounts.none") : "…"}</p>
			)}
			{failed && <p role="alert" className="text-warning text-xs">{t("bedrockAccounts.loadFailed")}</p>}
			{adding && <BedrockAccountModal onAdded={added} onClose={() => setAdding(false)} t={t} />}
		</div>
	);
}
