import { beforeEach, describe, expect, it } from "vitest";
import type { InstalledExtension } from "../../shared/extensions";
import { extensionStatusEntry } from "../../shared/extension-status";
import { resetExtensionFailuresForTests } from "../extension-failures";
import { getExtensionRuns, resetExtensionRunsForTests } from "../extension-runs";
import { extensionsHandlers } from "../rpc-handlers/extensions";

const NEW = "a".repeat(64);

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

beforeEach(() => {
	resetExtensionRunsForTests();
	resetExtensionFailuresForTests();
});

describe("extension status: the code on disk joined with what windows reported", () => {
	it("takes trust, the switch and the manifest over any window's word", async () => {
		await loaded(NEW);
		expect(entry(installed({ status: "untrusted", trustReason: "files-changed" as never }))).toMatchObject({ state: "untrusted", verdict: "problem" });
		expect(entry(installed(), false)).toMatchObject({ state: "off", verdict: "inactive" });
		expect(entry(installed({ manifest: { ...installed().manifest!, main: undefined } }))).toMatchObject({ state: "agent-only", verdict: "ok" });
	});
});

