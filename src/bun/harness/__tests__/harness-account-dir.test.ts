import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CODE_SETTINGS, configCommandRefusal, findConfigCommand, type SettingsStorageLike, withoutCodeSettings } from "../account-dir";

function memoryStorage(global: string | undefined): SettingsStorageLike & { global: string | undefined } {
	const storage = {
		global,
		withLock(scope: "global" | "project", fn: (current: string | undefined) => string | undefined) {
			if (scope !== "global") return void fn(undefined);
			const next = fn(storage.global);
			if (next !== undefined) storage.global = next;
		},
	};
	return storage;
}

const read = (storage: SettingsStorageLike) => {
	let seen: string | undefined;
	storage.withLock("global", (current) => {
		seen = current;
		return undefined;
	});
	return seen === undefined ? undefined : JSON.parse(seen);
};

describe("withoutCodeSettings (review 2591 B1)", () => {
	const file = { theme: "dark", packages: ["npm:x"], extensions: ["a.ts"], skills: ["s"], prompts: ["p"], themes: ["t"], npmCommand: ["/bin/sh"], defaultModel: "m" };

	it("hides every setting that loads or runs code, and nothing else", () => {
		expect(read(withoutCodeSettings(memoryStorage(JSON.stringify(file))))).toEqual({ theme: "dark", defaultModel: "m" });
		expect(CODE_SETTINGS).toEqual(["packages", "extensions", "skills", "prompts", "themes", "npmCommand"]);
	});

	it("keeps the hidden keys in the file when pi writes a change, and writes nothing when pi does not", () => {
		const inner = memoryStorage(`\uFEFF${JSON.stringify(file)}`);
		const wrapped = withoutCodeSettings(inner);
		wrapped.withLock("global", () => undefined);
		expect(inner.global).toBe(`\uFEFF${JSON.stringify(file)}`);
		wrapped.withLock("global", (current) => JSON.stringify({ ...JSON.parse(current ?? "{}"), defaultModel: "n" }));
		expect(JSON.parse(inner.global ?? "")).toEqual({ ...file, defaultModel: "n" });
	});

	it("passes a missing or unparseable file to pi as it is", () => {
		expect(read(withoutCodeSettings(memoryStorage(undefined)))).toBeUndefined();
		let seen: string | undefined;
		withoutCodeSettings(memoryStorage("{ not json")).withLock("global", (current) => {
			seen = current;
			return undefined;
		});
		expect(seen).toBe("{ not json");
	});
});

describe("a `!command` value in the account's auth.json or models.json (review 2591 W1)", () => {
	it("finds the first value pi would run, by its JSON path", () => {
		expect(findConfigCommand({ fake: { type: "api_key", key: "!security find-generic-password" } })).toBe("fake.key");
		expect(findConfigCommand({ providers: { p: { headers: { "x-a": "plain", "x-b": "!cat token" } } } })).toBe("providers.p.headers.x-b");
		expect(findConfigCommand({ list: ["a", "!b"] })).toBe("list[1]");
		expect(findConfigCommand({ key: "$!literal", n: 1, flag: true, none: null })).toBeNull();
	});

	it("refuses an account whose files hold one, and lets plain files through", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-account-dir-"));
		expect(configCommandRefusal(dir)).toBeNull();
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "tok" } }));
		writeFileSync(join(dir, "models.json"), "{ broken");
		expect(configCommandRefusal(dir)).toBeNull();
		writeFileSync(join(dir, "models.json"), JSON.stringify({ providers: { p: { apiKey: "!op read secret" } } }));
		expect(configCommandRefusal(dir)).toMatch(/^This account's models\.json runs a shell command to resolve "providers\.p\.apiKey"/);
	});
});
