import { useEffect, useState } from "react";
import type { BedrockAccount } from "../../shared/bedrock-accounts";
import { api } from "../rpc";

export interface BedrockAccountsRead {
	/** Null until read. A failed read keeps what an earlier one said. */
	accounts: BedrockAccount[] | null;
	/** The newest read failed: `accounts` may be missing or old. */
	failed: boolean;
}

/** The Amazon Bedrock accounts, followed while `wanted`. */
export function useBedrockAccounts(wanted = true): BedrockAccountsRead {
	const [read, setRead] = useState<BedrockAccountsRead>({ accounts: null, failed: false });
	useEffect(() => {
		if (!wanted) return;
		// Only the newest read counts: an older answer would bring back a removed account.
		let newest = 0;
		const load = () => {
			const mine = ++newest;
			api.request.listBedrockAccounts({}).then(
				(accounts) => mine === newest && setRead({ accounts, failed: false }),
				(error) => {
					console.warn("[bedrock-accounts] Could not list the accounts", error);
					if (mine === newest) setRead((held) => ({ ...held, failed: true }));
				},
			);
		};
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => {
			newest = -1;
			window.removeEventListener("rpc:harnessAccountsChanged", load);
		};
	}, [wanted]);
	return read;
}
