import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { claudeModelBaseId, parseClaudeModelEntitlements, readClaudeModelEntitlements } from "../claude-model-entitlements";

function fileWith(content: string): string {
	const file = join(mkdtempSync(join(tmpdir(), "claude-entitlements-")), ".claude.json");
	writeFileSync(file, content);
	return file;
}

describe("parseClaudeModelEntitlements", () => {
	it("returns the models marked not entitled, and only those", () => {
		const denied = parseClaudeModelEntitlements({
			modelAccessCache: [
				{ apiName: "claude-opus-5-6", entitled: false },
				{ apiName: "claude-sonnet-5-6", entitled: false },
				{ apiName: "claude-opus-5-5", entitled: true },
			],
		});
		expect(denied && [...denied].sort()).toEqual(["claude-opus-5-6", "claude-sonnet-5-6"]);
	});

	it("never denies a model another entry marks entitled", () => {
		const denied = parseClaudeModelEntitlements({
			modelAccessCache: [
				{ apiName: "claude-opus-5-6", entitled: false },
				{ apiName: "claude-opus-5-6", entitled: true },
			],
		});
		expect(denied?.size).toBe(0);
	});

	it("reads an empty cache (a Pro login) as nothing denied", () => {
		expect(parseClaudeModelEntitlements({ modelAccessCache: [] })?.size).toBe(0);
	});

	it("returns null for a missing cache or any shape it does not know", () => {
		expect(parseClaudeModelEntitlements({}), "missing key").toBeNull();
		expect(parseClaudeModelEntitlements({ modelAccess: [] }), "renamed key").toBeNull();
		expect(parseClaudeModelEntitlements({ modelAccessCache: { "claude-opus-5-6": false } }), "object map").toBeNull();
		expect(parseClaudeModelEntitlements({ modelAccessCache: [{ apiName: "claude-opus-5-6", entitled: "no" }] }), "non-boolean").toBeNull();
		expect(parseClaudeModelEntitlements({ modelAccessCache: [{ name: "claude-opus-5-6", entitled: false }] }), "renamed field").toBeNull();
		expect(parseClaudeModelEntitlements({ modelAccessCache: [null] }), "null entry").toBeNull();
		expect(parseClaudeModelEntitlements([]), "array root").toBeNull();
		expect(parseClaudeModelEntitlements(null), "null root").toBeNull();
	});
});

describe("claudeModelBaseId", () => {
	it("drops the context suffix a preset model carries", () => {
		expect(claudeModelBaseId("claude-opus-5-6[1m]")).toBe("claude-opus-5-6");
		expect(claudeModelBaseId("claude-sonnet-5-6")).toBe("claude-sonnet-5-6");
	});
});

describe("readClaudeModelEntitlements", () => {
	it("reads the cache from the file", async () => {
		const file = fileWith(JSON.stringify({ modelAccessCache: [{ apiName: "claude-opus-5-6", entitled: false }] }));
		expect([...((await readClaudeModelEntitlements(file)) ?? [])]).toEqual(["claude-opus-5-6"]);
	});

	it("returns null for a missing, garbled or empty file", async () => {
		expect(await readClaudeModelEntitlements(join(tmpdir(), "no-such-claude-dir", ".claude.json")), "missing").toBeNull();
		expect(await readClaudeModelEntitlements(fileWith("{ not json")), "garbled").toBeNull();
		expect(await readClaudeModelEntitlements(fileWith("")), "empty").toBeNull();
	});
});

