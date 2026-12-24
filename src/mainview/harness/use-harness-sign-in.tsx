import { type ReactNode, useCallback, useState } from "react";
import type { NamedAccount } from "../../shared/harness-account-label";
import type { HarnessSignInState } from "../../shared/harness-accounts";
import HarnessSignInModal from "../components/global-settings/HarnessSignInModal";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";

type SignInAccount = NamedAccount & { id: string };

/** Opens the dev3 harness sign-in in place, for a new account or one more sign-in on `account`: no trip to Settings. */
export function useHarnessSignIn(): { open: (account: SignInAccount | null) => void; modal: ReactNode } {
	const t = useT();
	const [session, setSession] = useState<{ state: HarnessSignInState; account: SignInAccount | null } | null>(null);
	const open = useCallback((account: SignInAccount | null) => {
		api.request.openHarnessSignIn({ accountId: account?.id ?? null }).then(
			(state) => setSession({ state, account }),
			(err) => toast.error(err instanceof Error ? err.message : String(err), { source: "settings" }),
		);
	}, []);
	const modal = session ? (
		<HarnessSignInModal key={session.state.sessionId} initial={session.state} account={session.account} onClosed={() => setSession(null)} t={t} />
	) : null;
	return { open, modal };
}
