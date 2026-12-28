import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { HarnessComposerAccount } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { HarnessUnroutedNotes } from "../HarnessRoutes";

vi.mock("../../rpc", () => ({ api: { request: {} } }));

it("does not send an already signed-in account back into sign-in for an incompatible model", () => {
	const openai: HarnessComposerAccount = { id: "openai", label: "OpenAI", signedIn: true, signIns: [{ provider: "openai-codex", type: "oauth" }] };
	const signedOut: HarnessComposerAccount = { id: "signed-out", label: "Signed out", signedIn: false, signIns: [] };
	render(
		<I18nProvider>
			<HarnessUnroutedNotes
				accounts={[openai, signedOut]}
				unrouted={{ loading: [], unknown: [], without: [{ account: openai, reason: "no-sign-in" }, { account: signedOut, reason: "signed-out" }] }}
				model={{ label: "Claude Opus", provider: "anthropic" }}
				onSignIn={() => {}}
			/>
		</I18nProvider>,
	);
	expect(within(screen.getByTestId("harness-unrouted")).getAllByRole("button")).toHaveLength(1);
	expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
});
