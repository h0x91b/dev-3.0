import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { InstalledExtension } from "../../shared/extensions";
import { formatExtensionDevEvent } from "../../shared/extension-dev";
import { describeExtensionState, extensionStatusEntry } from "../../shared/extension-status";
import { extensionTypesModule } from "../../shared/extension-types/render";
import { EXTENSION_TYPES } from "../../shared/extension-types/text";
import { EXTENSION_API_VERSION } from "../../shared/extensions";
import { recordExtensionFailureReport, resetExtensionFailuresForTests } from "../extension-failures";
import { getExtensionRuns, resetExtensionRunsForTests } from "../extension-runs";
import { extensionsHandlers } from "../rpc-handlers/extensions";

const NEW = "a".repeat(64);
const OLD = "b".repeat(64);

function installed(overrides: Partial<InstalledExtension> = {}): InstalledExtension {
	return {
		id: "demo",
		status: "active",
		codeHash: NEW,
		manifest: { id: "demo", name: "Demo", version: "1.0.0", publisher: "P", engines: { dev3: "^1.0.0" }, main: "index.js", contributes: { boardViews: [{ id: "main", label: "Demo" }], harnessPanels: [{ id: "side" }] } },
		...overrides,
	};
}

const entry = (ext = installed(), enabled = true) => extensionStatusEntry(ext, getExtensionRuns("demo"), enabled);
const loaded = (codeHash: string, waiting = false) => extensionsHandlers.reportExtensionLoaded({ id: "demo", codeHash, waiting });
const crash = (codeHash: string) => recordExtensionFailureReport({ extensionId: "demo", kind: "render", message: "boom", itemId: "demo:main", codeHash });

beforeEach(() => {
	resetExtensionRunsForTests();
	resetExtensionFailuresForTests();
});

describe("extension status: the code on disk joined with what windows reported", () => {
	it("is pending until a window reports, waiting for a board, then ok", async () => {
		expect(entry()).toMatchObject({ state: "not-loaded", verdict: "pending", notRendered: ["demo:main", "demo:side"] });
		await loaded(NEW, true);
		expect(entry()).toMatchObject({ state: "waiting", verdict: "pending" });
		await loaded(NEW);
		await extensionsHandlers.reportExtensionRendered({ id: "demo", codeHash: NEW, itemId: "demo:main" });
		expect(entry()).toMatchObject({ state: "running", verdict: "ok", rendered: ["demo:main"], notRendered: ["demo:side"] });
	});

	it("never credits or blames the code on disk for what an older version did", async () => {
		await loaded(OLD);
		crash(OLD);
		expect(entry()).toMatchObject({ state: "not-loaded", verdict: "pending", staleWindow: true });
		expect(describeExtensionState(entry())).toContain("reload the window");
	});

	it("reports a crash of this code, and forgets it once the extension runs again", async () => {
		await loaded(NEW);
		crash(NEW);
		expect(entry()).toMatchObject({ state: "failed", verdict: "problem", failure: { message: "boom", itemId: "demo:main" } });
		await loaded(NEW);
		expect(entry()).toMatchObject({ state: "running", verdict: "ok" });
	});

	it("keeps the failure that unloaded it, whatever the dying plugin reports after", () => {
		recordExtensionFailureReport({ extensionId: "demo", kind: "apply", message: "cause", codeHash: NEW, unloaded: true });
		crash(NEW);
		expect(entry().failure?.message).toBe("cause");
	});

	it("takes trust, the switch and the manifest over any window's word", async () => {
		await loaded(NEW);
		expect(entry(installed({ status: "untrusted", trustReason: "files-changed" as never }))).toMatchObject({ state: "untrusted", verdict: "problem" });
		expect(entry(installed(), false)).toMatchObject({ state: "off", verdict: "inactive" });
		expect(entry(installed({ manifest: { ...installed().manifest!, main: undefined } }))).toMatchObject({ state: "agent-only", verdict: "ok" });
	});

	it("ignores a report without a real hash or about another extension's item", async () => {
		await extensionsHandlers.reportExtensionLoaded({ id: "demo", codeHash: "nope" });
		await extensionsHandlers.reportExtensionRendered({ id: "demo", codeHash: NEW, itemId: "other:main" });
		expect(entry()).toMatchObject({ state: "not-loaded", rendered: [] });
	});
});

describe("dev3 extension dev output", () => {
	const outcome = { event: "outcome", revision: 2, result: "failed", extensionId: "demo", codeHash: NEW, failure: { kind: "render", message: "boom", itemId: "demo:main", at: "", lastAt: "", count: 1, stack: "Error: boom\n    at View (index.js:3:9)\n    at react (http://x/assets/app.js:1:1)" } } as const;

	it("prints a failure with only the extension's own stack frames", () => {
		expect(formatExtensionDevEvent(outcome as never, false)).toBe("#2 failed demo (aaaaaaaa)\n  render failure in demo:main: boom\n    at View (index.js:3:9)\n");
	});

	it("says what an ok did not check", () => {
		const text = formatExtensionDevEvent({ event: "outcome", revision: 1, result: "ok", extensionId: "demo", codeHash: NEW, notRendered: ["demo:side"], agentNotRun: true }, false);
		expect(text).toContain("not drawn, so not checked: demo:side");
		expect(text).toContain("agent.js is not run here");
	});

	it("prints one JSON object per line", () => {
		const line = formatExtensionDevEvent(outcome as never, true);
		expect(line.trimEnd()).not.toContain("\n");
		expect(JSON.parse(line)).toEqual(outcome);
	});
});

describe("dev3 extension types", () => {
	const dir = `${import.meta.dirname}/../../shared/extension-types`;
	const contract = readFileSync(`${dir}/contract.ts`, "utf8");

	it("prints contract.ts as it is (after an edit run `bun scripts/generate-extension-types.ts`)", () => {
		expect(readFileSync(`${dir}/text.ts`, "utf8")).toBe(extensionTypesModule(contract));
		expect(EXTENSION_TYPES).toBe(contract);
	});

	it("is self-contained and names the current API version", () => {
		expect(contract).not.toMatch(/^import /m);
		expect(contract).toContain(`extension API ${EXTENSION_API_VERSION},`);
	});
});
