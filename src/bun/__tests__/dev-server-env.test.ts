import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BLOCKED_DEV_SERVER_ENV_KEYS, parseDevServerEnvPair } from "../../shared/dev-server-env";

describe("parseDevServerEnvPair", () => {
	// The whole point of the blocklist: a caller must not be able to move the
	// server off the port `--wait` polls, or rewrite the pane's PATH.
	it("rejects every name dev3 owns", () => {
		for (const key of [...BLOCKED_DEV_SERVER_ENV_KEYS, "DEV3_PORT0", "DEV3_PORT12"]) {
			expect(parseDevServerEnvPair(`${key}=x`), key).toHaveProperty("error");
		}
	});
});

describe("dev-server env store", () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-env-store-"));
		process.env.DEV3_TEST_ROOT = root;
		vi.resetModules();
	});

	afterEach(() => {
		delete process.env.DEV3_TEST_ROOT;
		rmSync(root, { recursive: true, force: true });
	});

	// DEV3_TEST_ROOT is read at import time, so the store must be imported fresh
	// inside each test rather than at the top of the file.
	async function store() {
		return await import("../dev-server-env-store");
	}

	// The temp dir is shared by every user of the machine, and a value can be a token.
	it.skipIf(process.platform === "win32")("writes the store owner-only, even over a world-readable leftover", async () => {
		const { saveDevServerEnv } = await store();
		const path = join(root, "dev3-task-6-dev-server-env.json");
		writeFileSync(path, "{}", "utf-8");
		chmodSync(path, 0o644);
		saveDevServerEnv("task-6", "dev", { SECRET_TOKEN: "abc" });
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	// One store per server: restarting the API must not inherit what the front
	// end was started with.
	it("keeps each dev server's env apart", async () => {
		const { saveDevServerEnv, readDevServerEnv, clearDevServerEnv } = await store();
		saveDevServerEnv("task-6", "dev", { FRONT: "1" });
		saveDevServerEnv("task-6", "api", { BACK: "1" });
		expect(readDevServerEnv("task-6", "dev")).toEqual({ FRONT: "1" });
		expect(readDevServerEnv("task-6", "api")).toEqual({ BACK: "1" });
		clearDevServerEnv("task-6", "api");
		expect(readDevServerEnv("task-6", "dev")).toEqual({ FRONT: "1" });
		expect(readDevServerEnv("task-6", "api")).toEqual({});
	});
});
