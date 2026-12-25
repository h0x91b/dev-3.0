import { expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ accounts: [] as object[], auto: null as unknown }));
vi.mock("../harness/accounts", () => ({ harnessComposerAccounts: () => ({ accounts: world.accounts, activeId: "a" }) }));
vi.mock("../harness/auto-account", () => ({ previewHarnessAutoAccount: async () => world.auto }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ harnessConversationHandlers: { listHarnessModels: async ({ accountId }: { accountId: string }) => [{ provider: "mock", id: accountId, name: accountId }] } }));

import { readCoordinatorDev3Block } from "../coordinator-dev3-readiness";

const config = (model: string) => `dev3-never-ask|model=mock/${model}`;
const account = (id: string, signedIn = true) => ({ id, label: id, signedIn, signIns: signedIn ? [{ provider: "mock", type: "oauth" }] : [] });

it("checks a coordinator on the account it starts on, never on the default in its place", async () => {
	world.accounts = [account("a"), account("b"), account("out", false)];
	expect(await readCoordinatorDev3Block(config("a"))).toBeNull();
	expect(await readCoordinatorDev3Block(config("b"), "b")).toBeNull();
	expect(await readCoordinatorDev3Block(config("a"), "b")).toBe("no-model");
	expect(await readCoordinatorDev3Block(config("a"), "out")).toBe("signed-out");
	expect(await readCoordinatorDev3Block(config("a"), "gone")).toBe("signed-out");
});

it("blocks Auto only when no subscription runs the model: a spent limit is the launch's to report", async () => {
	world.accounts = [account("a")];
	world.auto = { ok: false, why: "no-account" };
	expect(await readCoordinatorDev3Block(config("a"), "auto")).toBe("no-model");
	world.auto = { ok: false, why: "limits" };
	expect(await readCoordinatorDev3Block(config("a"), "auto")).toBeNull();
	world.accounts = [];
	expect(await readCoordinatorDev3Block(config("a"), "auto")).toBe("no-account");
});
