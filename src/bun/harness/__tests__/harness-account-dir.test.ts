import { lstatSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AccountFilesRefused, CODE_SETTINGS, configCommandRefusal, createAccountRuntime, findConfigCommand, type SettingsStorageLike, signOutWithoutRuntime, withoutCodeSettings } from "../account-dir";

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
		writeFileSync(join(dir, "models.json"), "\uFEFF{}");
		expect(configCommandRefusal(dir)).toBeNull();
		writeFileSync(join(dir, "models.json"), JSON.stringify({ providers: { p: { apiKey: "!op read secret" } } }));
		expect(configCommandRefusal(dir)).toMatch(/^This account's models\.json runs a shell command to resolve "providers\.p\.apiKey"/);
	});

	// pi strips comments and trailing commas from models.json and resolves what is left (review 2591 D-B1).
	it.each([
		["a comment", '{\n  // note\n  "providers": { "p": { "apiKey": "!echo ran" } }\n}'],
		["a trailing comma", '{ "providers": { "p": { "apiKey": "!echo ran" } }, }'],
		["anything else that is not strict JSON", "{ broken"],
	])("refuses a file with %s instead of skipping it", (_case, text) => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-account-dir-"));
		writeFileSync(join(dir, "models.json"), text);
		expect(configCommandRefusal(dir)).toMatch(/^This account's models\.json is not plain JSON \(.+\), so dev3 cannot check it for commands\. Fix or remove models\.json\.$/);
	});
});

describe("createAccountRuntime (review 2591 D-B2)", () => {
	const factory = () => {
		const calls: unknown[] = [];
		return { calls, create: async (options: unknown) => (calls.push(options), { runtime: true }) };
	};

	it("checks the files before every runtime it builds, and builds none for a refused account", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-account-dir-"));
		const runtime = factory();
		await expect(createAccountRuntime(runtime, dir, { refreshOnCreate: false })).resolves.toEqual({ runtime: true });
		expect(runtime.calls).toEqual([{ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json"), refreshOnCreate: false }]);
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ p: { type: "api_key", key: "!touch marker" } }));
		const refused = createAccountRuntime(runtime, dir);
		await expect(refused).rejects.toBeInstanceOf(AccountFilesRefused);
		await expect(refused).rejects.toThrow(/auth\.json runs a shell command to resolve "p\.key"/);
		expect(runtime.calls).toHaveLength(1);
	});
});


describe("signOutWithoutRuntime (review 2591 C-N2)", () => {
	it("drops only that provider's entry, keeping the rest and the owner-only mode, and runs nothing", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-account-dir-"));
		const auth = join(dir, "auth.json");
		writeFileSync(auth, JSON.stringify({ fake: { type: "api_key", key: "!touch marker" }, other: { type: "api_key", key: "kept" } }));
		signOutWithoutRuntime(dir, "fake");
		expect(JSON.parse(readFileSync(auth, "utf8"))).toEqual({ other: { type: "api_key", key: "kept" } });
		expect(statSync(auth).mode & 0o777).toBe(0o600);
		expect(readdirSync(dir)).toEqual(["auth.json"]);
		expect(configCommandRefusal(dir)).toBeNull();
	});

	it("leaves a missing file or an absent provider alone", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-account-dir-"));
		signOutWithoutRuntime(dir, "fake");
		expect(readdirSync(dir)).toEqual([]);
		writeFileSync(join(dir, "auth.json"), '{"other":1}');
		signOutWithoutRuntime(dir, "fake");
		expect(readFileSync(join(dir, "auth.json"), "utf8")).toBe('{"other":1}');
	});

	it("never writes through a link planted at its temp name, and leaves auth.json a regular file (review 2599 W1)", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-account-dir-"));
		const auth = join(dir, "auth.json");
		const original = JSON.stringify({ fake: { type: "api_key", key: "!touch marker" } });
		writeFileSync(auth, original);
		const victim = join(mkdtempSync(join(tmpdir(), "dev3-victim-")), "rc");
		writeFileSync(victim, "# the user's own file\n");
		const planted = join(dir, "auth.json.planted");
		symlinkSync(victim, planted);
		expect(() => signOutWithoutRuntime(dir, "fake", () => planted)).toThrow(/EEXIST/);
		expect(readFileSync(victim, "utf8")).toBe("# the user's own file\n");
		expect(lstatSync(auth).isFile()).toBe(true);
		expect(readFileSync(auth, "utf8")).toBe(original);
		// A dangling link is refused the same way.
		const dangling = join(dir, "auth.json.dangling");
		symlinkSync(join(dir, "nowhere"), dangling);
		expect(() => signOutWithoutRuntime(dir, "fake", () => dangling)).toThrow(/EEXIST/);
		expect(readdirSync(dir).sort()).toEqual(["auth.json", "auth.json.dangling", "auth.json.planted"]);
	});

	it("refuses a symlinked auth.json instead of replacing or following it (review 2599 N1)", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-account-dir-"));
		const shared = join(mkdtempSync(join(tmpdir(), "dev3-shared-")), "auth.json");
		const text = JSON.stringify({ fake: { type: "api_key", key: "!touch marker" } });
		writeFileSync(shared, text);
		symlinkSync(shared, join(dir, "auth.json"));
		expect(() => signOutWithoutRuntime(dir, "fake")).toThrow(/symbolic link/);
		expect(lstatSync(join(dir, "auth.json")).isSymbolicLink()).toBe(true);
		expect(readFileSync(shared, "utf8")).toBe(text);
	});

	it.each([["not strict JSON", '{ "fake": 1, }'], ["not an object", "[1]"]])("refuses an auth.json that is %s, unchanged", (_case, text) => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-account-dir-"));
		writeFileSync(join(dir, "auth.json"), text);
		expect(() => signOutWithoutRuntime(dir, "fake")).toThrow();
		expect(readFileSync(join(dir, "auth.json"), "utf8")).toBe(text);
	});
});
