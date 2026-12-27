import { expect, it, vi } from "vitest";
import { runSignIn, type SignInRuntime } from "../harness/sign-in-runner";

it("signs in under dev3's own name, so the user does not grant his account to another app", async () => {
	const login = vi.fn<SignInRuntime["login"]>(async () => undefined);
	const runtime: SignInRuntime = { getProviders: () => [], login, logout: async () => {} };

	await runSignIn(runtime, { loginId: "l1", providerId: "openai-chatgpt", method: "oauth", deviceId: "d1" }, () => {}).done;

	expect(login.mock.calls[0]?.[3]).toMatchObject({ agentName: "dev3" });
});
