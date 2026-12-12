import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ActiveAgentExtension } from "../../extensions";
import { agentExtensionFailure, failedAgentExtension, turnAgentExtensions } from "../trusted-tier";
import { agentImportRefusal, PI_EXTENSION_MODULES, type ScanImports, verifyTrustedExtensions } from "../trusted-extensions";

const ext = (id: string, path = `/store/${id}/aa.js`): ActiveAgentExtension => ({ id, name: `Ext ${id}`, path, agentSha256: `${id}-hash` });
/** Literal import specifiers, as Bun.Transpiler.scanImports reports them (the worker's real scanner). */
const scan: ScanImports = (code) => [...code.matchAll(/(?:from |import\(|require\()"([^"]+)"/g)].map((m) => ({ path: m[1] }));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("turnAgentExtensions: the host's one choice of a turn's agent extensions", () => {
	it("asks for none on someone else's code, and never calls the store for it", async () => {
		const active = vi.fn(async () => [ext("a")]);
		expect(await turnAgentExtensions({ foreignCode: true }, active)).toEqual({ extensions: [], set: "" });
		expect(active).not.toHaveBeenCalled();
	});

	it("names the set by id and hash in a stable order, so a worker is shared only by turns loading the same code", async () => {
		const turn = await turnAgentExtensions({}, async (kind) => (kind.foreignCode ? [] : [ext("b"), ext("a")]));
		expect(turn.extensions.map((e) => e.id)).toEqual(["a", "b"]);
		expect(turn.set).toBe("a@a-hash,b@b-hash");
		expect((await turnAgentExtensions({ foreignCode: false }, async () => [])).set).toBe("");
	});

	it("finds the extension a load error names, and words the turn's error after it", () => {
		const turn = { extensions: [ext("a"), ext("b")], set: "x" };
		expect(failedAgentExtension(["/dev3/own.ts: boom", "/store/b/aa.js: SyntaxError: x"], turn)).toEqual({ id: "b", name: "Ext b", error: "SyntaxError: x" });
		expect(failedAgentExtension(["/dev3/own.ts: boom"], turn)).toBeNull();
		expect(failedAgentExtension(undefined, turn)).toBeNull();
		expect(agentExtensionFailure({ name: "Ext b", error: "SyntaxError: x" })).toMatch(/^The extension "Ext b" failed to load its agent part, so this turn did not run: SyntaxError: x\. Disable it/);
	});
});

describe("verifyTrustedExtensions: the worker's last check (review 2593 W2b, W3)", () => {
	const dir = mkdtempSync(join(tmpdir(), "dev3-trusted-"));
	const write = (name: string, code: string) => {
		const path = join(dir, name);
		writeFileSync(path, code);
		return { id: name, path, sha256: sha(code) };
	};

	it("loads nothing on a foreign-code turn, whatever the host sent", () => {
		const ref = write("ok.js", "export default function () {}");
		expect(verifyTrustedExtensions([ref], true, scan)).toEqual({ paths: [], errors: [] });
		expect(verifyTrustedExtensions([ref], false, scan)).toEqual({ paths: [ref.path], errors: [] });
	});

	it("refuses a file that is not the consented bytes, or is gone", () => {
		const ref = write("swapped.js", "export default function () {}");
		writeFileSync(ref.path, "export default function () { process.exit(1); }");
		expect(verifyTrustedExtensions([ref, { id: "gone", path: join(dir, "gone.js"), sha256: "x" }], false, scan).errors).toEqual([
			`${ref.path}: is not the code that was consented to`,
			`${join(dir, "gone.js")}: cannot be read`,
		]);
	});

	it("allows builtins and pi's own packages, and refuses any other import, static, dynamic or require", () => {
		expect(agentImportRefusal(`import { readFileSync } from "node:fs"; import fs from "fs"; import { Type } from "@sinclair/typebox"; import "@earendil-works/pi-coding-agent";`, scan)).toBeNull();
		for (const spec of ["./lib.js", "../other/agent.js", "lodash", "/abs/x.js", "@earendil-works/pi-coding-agent/dist/x.js"]) {
			for (const form of [`import x from "${spec}";`, `await import("${spec}");`, `require("${spec}");`]) {
				expect(agentImportRefusal(form, scan)).toBe(`imports "${spec}": an agent part may import only node builtins and the pi packages dev3 bundles`);
			}
		}
		expect(agentImportRefusal("x", () => { throw new Error("Unexpected token"); })).toMatch(/^cannot be parsed as JavaScript \(Unexpected token\)$/);
	});

	it("lists exactly the packages pi's loader serves an extension", () => {
		const source = readFileSync(join(process.cwd(), "node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/virtual-modules.js"), "utf8");
		const served = [...new Set([...source.matchAll(/^\s*"([@a-z0-9/._-]+)":/gm)].map((m) => m[1]))].sort();
		expect([...PI_EXTENSION_MODULES].sort()).toEqual(served);
	});
});
