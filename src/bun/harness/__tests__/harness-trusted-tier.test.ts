import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ActiveAgentExtension } from "../../extensions";
import { agentExtensionFailure, failedAgentExtension, turnAgentExtensions } from "../trusted-tier";
import { agentImportRefusal, PI_EXTENSION_MODULES, type ScanImports, verifiedPartFactory, verifyTrustedExtensions } from "../trusted-extensions";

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

	it("finds the extension a load error names by its id, raw, and words only the board's line", () => {
		const exts = [ext("a"), ext("b")];
		const failed = failedAgentExtension(["/dev3/own.ts: boom", "<inline:dev3-extension:b>: SyntaxError: x"], exts);
		expect(failed).toEqual({ id: "b", name: "Ext b", error: "SyntaxError: x" });
		expect(failedAgentExtension(["/dev3/own.ts: boom", "<inline:dev3-extension:bb>: x"], exts)).toBeNull();
		expect(failedAgentExtension(undefined, exts)).toBeNull();
		expect(agentExtensionFailure(failed as NonNullable<typeof failed>)).toBe('The extension "Ext b" failed to load its agent part: SyntaxError: x');
	});
});

describe("verifyTrustedExtensions: the worker's last check (review 2593 W2b, W3)", () => {
	const dir = mkdtempSync(join(tmpdir(), "dev3-trusted-"));
	const write = (name: string, code: string) => {
		const path = join(dir, name);
		writeFileSync(path, code);
		return { id: name, name, path, sha256: sha(code) };
	};

	it("loads nothing on a foreign-code turn, whatever the host sent", () => {
		const ref = write("ok.js", "export default function () {}");
		expect(verifyTrustedExtensions([ref], true, scan)).toEqual({ parts: [], errors: [] });
		expect(verifyTrustedExtensions([ref], false, scan)).toEqual({ parts: [{ id: "ok.js", path: ref.path, source: "export default function () {}" }], errors: [] });
	});

	it("refuses a file that is not the consented bytes, or is gone", () => {
		const ref = write("swapped.js", "export default function () {}");
		writeFileSync(ref.path, "export default function () { process.exit(1); }");
		expect(verifyTrustedExtensions([ref, { id: "gone", name: "Gone", path: join(dir, "gone.js"), sha256: "x" }], false, scan).errors).toEqual([
			"<inline:dev3-extension:swapped.js>: is not the code that was consented to",
			"<inline:dev3-extension:gone>: cannot be read",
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

	it("refuses the literal require forms Bun's scan does not report (review 2594 W3, D4)", () => {
		const forms = [
			'import.meta.require("./lib.js");',
			'module.require("./lib.js");',
			"import.meta . require ('x')",
			"const r = import.meta.require; r('x');",
			"(0, module.require)('x');",
			'import.meta["require"]("x");',
			"module[ 'require' ]('x');",
			"import.meta[`require`]('x');",
			"module?.require('x');",
			"import.meta?.require('x');",
			"module?.['require']('x');",
		];
		for (const form of forms) {
			expect(agentImportRefusal(form, scan), form).toBe("uses import.meta.require or module.require: an agent part must be one bundled file");
		}
	});

	it("lets names that only start with require, or another object's module, through (review 2596 N2)", () => {
		expect(agentImportRefusal("const x = module.requireCount + import.meta.requireAll;", scan)).toBeNull();
		expect(agentImportRefusal("const a = $module.require; const b = this.module.require;", scan)).toBeNull();
	});

	it("runs the source it was handed, through pi's jiti with the disk cache off, never the file again (review 2594 W1)", async () => {
		const part = { id: "p", path: join(dir, "p.js"), source: "export default (api) => { api.seen = 1; }" };
		writeFileSync(part.path, "export default (api) => { api.seen = 'the file, read again'; }");
		const createJiti = vi.fn((_id: string, _options: Record<string, unknown>) => ({
			evalModule: async (source: string) => ({ default: new Function("return " + source.replace("export default ", ""))() }),
		}));
		const api: { seen?: unknown } = {};
		await verifiedPartFactory({ createJiti, VIRTUAL_MODULES: { typebox: {} } }, part)(api);
		expect(api.seen).toBe(1);
		expect(createJiti.mock.calls[0][1]).toMatchObject({ fsCache: false, moduleCache: false, virtualModules: { typebox: {} } });
		const nothing = { createJiti: () => ({ evalModule: async () => ({}) }), VIRTUAL_MODULES: {} };
		await expect(verifiedPartFactory(nothing, part)({})).rejects.toThrow("does not export a factory function");
	});

	it("lists exactly the packages pi's loader serves an extension", () => {
		const source = readFileSync(join(process.cwd(), "node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/virtual-modules.js"), "utf8");
		const served = [...new Set([...source.matchAll(/^\s*"?([@a-z0-9/._-]+)"?: bundled/gm)].map((m) => m[1]))].sort();
		expect([...PI_EXTENSION_MODULES].sort()).toEqual(served);
	});
});
