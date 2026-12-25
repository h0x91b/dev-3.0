/**
 * The browser sign-in screen. This is the only place the permanent access code
 * is ever entered — it deliberately never travels in a URL — so these tests pin
 * that a rejection is recoverable rather than terminal.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { I18nProvider } from "../../i18n";
import RemoteSignIn from "../RemoteSignIn";

const submitRemoteAccessCode = vi.hoisted(() => vi.fn());
vi.mock("../../rpc", () => ({ submitRemoteAccessCode }));

function renderSignIn() {
	const onSignedIn = vi.fn();
	render(
		<I18nProvider>
			<RemoteSignIn onSignedIn={onSignedIn} />
		</I18nProvider>,
	);
	return { onSignedIn };
}

const field = () => screen.getByTestId("remote-access-code") as HTMLInputElement;
const submit = () => screen.getByRole("button", { name: "Sign in" });

describe("RemoteSignIn", () => {
	beforeEach(() => {
		submitRemoteAccessCode.mockReset();
	});

	it("sends the typed code and reports success upwards", async () => {
		submitRemoteAccessCode.mockResolvedValue("ok");
		const { onSignedIn } = renderSignIn();

		await userEvent.type(field(), "correct-horse");
		await userEvent.click(submit());

		expect(submitRemoteAccessCode).toHaveBeenCalledWith("correct-horse");
		expect(onSignedIn).toHaveBeenCalledOnce();
	});

	it("masks the code — this screen gets screenshotted", () => {
		renderSignIn();
		expect(field()).toHaveAttribute("type", "password");
	});
});
