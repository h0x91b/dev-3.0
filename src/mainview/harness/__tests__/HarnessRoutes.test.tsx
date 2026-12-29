import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { HarnessComposerAccount } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { HarnessUnroutedNotes } from "../HarnessRoutes";

vi.mock("../../rpc", () => ({ api: { request: {} } }));

it("lets an account without the model's provider connect it, and a signed-out account sign in", async () => {
	const openai: HarnessComposerAccount = { id: "openai", label: "OpenAI", signedIn: true, signIns: [{ provider: "openai-codex", type: "oauth" }] };
	const signedOut: HarnessComposerAccount = { id: "signed-out", label: "Signed out", signedIn: false, signIns: [] };
	const opened: string[] = [];
	render(
		<I18nProvider>
			<HarnessUnroutedNotes
				accounts={[openai, signedOut]}
				unrouted={{ loading: [], unknown: [], without: [{ account: openai, reason: "no-sign-in" }, { account: signedOut, reason: "signed-out" }] }}
				model={{ label: "Claude Opus", provider: "anthropic" }}
				onSignIn={(account) => opened.push(account.id)}
			/>
		</I18nProvider>,
	);
	const [incompatible, out] = screen.getAllByTestId("harness-account-without");
	await userEvent.click(within(incompatible!).getByRole("button", { name: "Connect a provider…" }));
	await userEvent.click(within(out!).getByRole("button", { name: "Sign in" }));
	expect(opened).toEqual(["openai", "signed-out"]);
});
