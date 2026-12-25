import { afterEach, describe, expect, it } from "vitest";
import { userInfo } from "node:os";
import { resolveAccountHome } from "../../shared/user-home";

const originalHome = process.env.HOME;

afterEach(() => {
	if (originalHome === undefined) delete process.env.HOME;
	else process.env.HOME = originalHome;
});

describe("resolveAccountHome", () => {
	it("answers the account database's home and ignores $HOME, which a launcher overrides", () => {
		process.env.HOME = "/launcher/private/home";
		expect(resolveAccountHome()).toBe(userInfo().homedir.replaceAll("\\", "/"));
	});
});
