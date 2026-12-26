import { useEffect, useState } from "react";
import type { BedrockAccount } from "../../shared/bedrock-accounts";
import { api } from "../rpc";

/** The Amazon Bedrock accounts, followed while `wanted`; null until read. */
export function useBedrockAccounts(wanted = true): BedrockAccount[] | null {
	const [accounts, setAccounts] = useState<BedrockAccount[] | null>(null);
	useEffect(() => {
		if (!wanted) return;
		let alive = true;
		const load = () => {
			api.request.listBedrockAccounts({}).then(
				(next) => alive && setAccounts(next),
				(error) => {
					console.warn("[bedrock-accounts] Could not list the accounts", error);
					if (alive) setAccounts((held) => held ?? []);
				},
			);
		};
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => {
			alive = false;
			window.removeEventListener("rpc:harnessAccountsChanged", load);
		};
	}, [wanted]);
	return accounts;
}
