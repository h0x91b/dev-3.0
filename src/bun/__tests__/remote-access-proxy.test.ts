import { describe, it, expect, vi } from "vitest";

vi.mock("electrobun/bun", () => ({
	PATHS: { VIEWS_FOLDER: "/nonexistent-views" },
	Utils: {},
	Updater: { localInfo: { version: vi.fn(), hash: vi.fn(), channel: vi.fn() } },
}));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../jwt", () => ({
	initSecret: vi.fn(),
	createQrToken: vi.fn(),
	createSessionToken: vi.fn(),
	exchangeQrForSession: vi.fn(),
	refreshSession: vi.fn(),
	verifySessionToken: vi.fn(),
}));
vi.mock("../settings", () => ({ loadSettingsSync: () => ({}) }));
vi.mock("../theme-state", () => ({ getCurrentUiTheme: () => "dark" }));

import { parseSharedProxyPath } from "../remote-access-server";

describe("parseSharedProxyPath", () => {
	it("rejects malformed paths", () => {
		expect(parseSharedProxyPath("/p/")).toBeNull();
		expect(parseSharedProxyPath("/p/abc")).toBeNull();
		expect(parseSharedProxyPath("/p//3000/foo")).toBeNull();
		expect(parseSharedProxyPath("/p/abc/notanumber/foo")).toBeNull();
	});

	it("rejects out-of-range ports", () => {
		expect(parseSharedProxyPath("/p/abc/0/foo")).toBeNull();
		expect(parseSharedProxyPath("/p/abc/70000/foo")).toBeNull();
		expect(parseSharedProxyPath("/p/abc/-1/foo")).toBeNull();
	});
});

