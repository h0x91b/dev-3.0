import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type HarnessImageGenAccount, type HarnessImageGenSetting, imageGenView, parseImageGenResult, parseImageGenSetting } from "../../../shared/image-gen";
import { ImageGenService } from "../image-gen-service";
import { changeImageGenSetting, imageGenSettingFile, readImageGenSetting } from "../image-gen-setting-store";

const account = (id: string, unusable?: HarnessImageGenAccount["unusable"]): HarnessImageGenAccount => ({ id, label: id, email: null, ...(unusable ? { unusable } : {}) });
const ID = `img-${"a".repeat(24)}`;

describe("parseImageGenSetting", () => {
	it("reads anything malformed as off", () => {
		for (const value of [undefined, null, true, "on", [], {}, { enabled: false }, { enabled: "true" }]) expect(parseImageGenSetting(value)).toEqual({ enabled: false });
	});

	it("is on only for a literal true, and keeps a pick while off", () => {
		expect(parseImageGenSetting({ enabled: true })).toEqual({ enabled: true });
		expect(parseImageGenSetting({ enabled: 1, accountId: "a" })).toEqual({ enabled: false, accountId: "a" });
		expect(parseImageGenSetting({ enabled: true, accountId: "a", extra: 1 })).toEqual({ enabled: true, accountId: "a" });
	});
});

describe("imageGenView", () => {
	it("is on with nothing stored, and suggests the first usable subscription", () => {
		expect(imageGenView(undefined, [account("key", "no-subscription"), account("free", "free-plan"), account("plus"), account("pro")])).toMatchObject({ enabled: true, selectedId: "plus", explicit: false, lost: false });
	});

	it("keeps a lost pick instead of naming another account", () => {
		expect(imageGenView({ enabled: true, accountId: "gone" }, [account("plus")])).toMatchObject({ enabled: true, selectedId: "gone", explicit: true, lost: true });
	});
});

describe("the setting's file", () => {
	let dir: string;
	const file = () => imageGenSettingFile(dir);
	beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "dev3-image-setting-"))));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("tells nothing chosen from an unreadable choice", async () => {
		expect(readImageGenSetting(file())).toBeUndefined();
		writeFileSync(file(), "{ broken");
		expect(readImageGenSetting(file())).toEqual({ enabled: false });
	});

	it("stores a change, and leaves the file alone for null or a throw", async () => {
		await changeImageGenSetting(file(), () => null);
		expect(existsSync(file())).toBe(false);
		await changeImageGenSetting(file(), (current) => (current ? null : { enabled: false, accountId: "a" }));
		await expect(changeImageGenSetting(file(), () => { throw new Error("no"); })).rejects.toThrow("no");
		expect(readImageGenSetting(file())).toEqual({ enabled: false, accountId: "a" });
		expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
	});
});

describe("the last look before a request leaves", () => {
	/** The user acts while the sign-in is being read. Port 9 answers nobody: a request would end as `unknown`, sent. */
	const drawWhile = async (act: (stored: { now?: HarnessImageGenSetting }) => void) => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-image-race-"));
		const stored: { now?: HarnessImageGenSetting } = {};
		const service = new ImageGenService({
			baseUrl: "http://127.0.0.1:9", dev3Home: dir,
			setting: async () => stored.now, changeSetting: async (change) => void (stored.now = change(stored.now) ?? stored.now),
			accounts: async () => [account("plus"), account("pro")],
			signIn: async () => (act(stored), { token: "synthetic", accountId: "acc-1" }),
		});
		const { result } = await service.host({ projectId: "p", taskId: "t" }).call({ runId: "r", worktreePath: dir, dir, attachments: [] }, { toolCallId: "c", prompt: "a lighthouse" }, new AbortController().signal);
		rmSync(dir, { recursive: true, force: true });
		return { result, stored: stored.now };
	};

	it("sends nothing once the user turned it off or picked another account", async () => {
		expect(await drawWhile((stored) => void (stored.now = { enabled: false }))).toMatchObject({ result: { state: "failed", reason: "off", sent: false }, stored: { enabled: false } });
		expect(await drawWhile((stored) => void (stored.now = { enabled: true, accountId: "pro" }))).toMatchObject({ result: { state: "failed", reason: "account", sent: false }, stored: { accountId: "pro" } });
	});
});

describe("parseImageGenResult", () => {
	it("keeps only checked fields", () => {
		expect(parseImageGenResult({ state: "done", image: { id: ID, mimeType: "image/png", bytes: 5, width: 2, height: "3", path: "/secret" }, inputs: [{ name: "a.png", sha256: "0".repeat(64), bytes: "x" }, { name: "b.png", sha256: "no" }, null], transparentBackground: "true", generationId: "gen-1", metadata: { a: 1 }, account: "Plus", workspace: "yes", token: "x" })).toEqual({ state: "done", image: { id: ID, mimeType: "image/png", bytes: 5 }, inputs: [{ name: "a.png", sha256: "0".repeat(64) }], generationId: "gen-1", account: "Plus" });
		expect(parseImageGenResult({ state: "failed", reason: "limit", sent: true, limitId: "image_gen", resetsAt: 9 })).toEqual({ state: "failed", reason: "limit", sent: true, limitId: "image_gen", resetsAt: 9 });
		expect(parseImageGenResult({ state: "failed", reason: "limit", sent: true, limitId: "codex" })).toEqual({ state: "failed", reason: "limit", sent: true });
	});

	it("refuses an id that is not one of its own, and an unknown reason", () => {
		expect(parseImageGenResult({ state: "done", image: { id: "../../etc", mimeType: "image/png" } })).toBeUndefined();
		expect(parseImageGenResult({ state: "failed", reason: "because" })).toBeUndefined();
	});
});
