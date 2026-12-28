import { type ReactNode, useCallback, useState } from "react";
import type { NamedAccount } from "../../shared/harness-account-label";
import type { HarnessSignInMethod, HarnessSignInState } from "../../shared/harness-accounts";
import HarnessSignInModal from "../components/global-settings/HarnessSignInModal";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";

type SignInAccount = NamedAccount & { id: string };

export interface SignInOptions {
	/** The provider picked before the dialog opened: it goes straight there, by way of its notice if it has one. */
	startWith?: { provider: string; method: HarnessSignInMethod } | null;
	/** Closes by itself after a sign-in, then this runs. */
	onSucceeded?: () => void | Promise<void>;
}

/** Opens the dev3 harness sign-in in place, for a new account or one more sign-in on `account`: no trip to Settings. */
export function useHarnessSignIn(): { open: (account: SignInAccount | null, options?: SignInOptions) => void; modal: ReactNode } {
	const t = useT();
	const [session, setSession] = useState<{ state: HarnessSignInState; account: SignInAccount | null; options?: SignInOptions } | null>(null);
	const open = useCallback((account: SignInAccount | null, options?: SignInOptions) => {
		api.request.openHarnessSignIn({ accountId: account?.id ?? null }).then(
			(state) => setSession({ state, account, options }),
			(err) => toast.error(err instanceof Error ? err.message : String(err), { source: "settings" }),
		);
	}, []);
	const modal = session ? (
		<HarnessSignInModal key={session.state.sessionId} initial={session.state} account={session.account} onClosed={() => setSession(null)} startWith={session.options?.startWith} onSucceeded={session.options?.onSucceeded} t={t} />
	) : null;
	return { open, modal };
}
