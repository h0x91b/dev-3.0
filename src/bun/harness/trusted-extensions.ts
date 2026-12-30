/**
 * The worker's last check on the trusted tier before pi runs anything
 * (`decisions/2026/12/13/harness-trusted-tier-extensions.md`, reviews 2593 and 2594). Worker-side, no pi import.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";

/** An installed extension's agent part, as the host verified and copied it: a content-addressed file. */
export interface TrustedExtensionRef {
	id: string;
	/** Its display name: the host's run-end names a failed part with it; the worker ignores it. */
	name: string;
	path: string;
	sha256: string;
	/** Faults of this very code in this chat so far (`extension-guard.ts`). */
	faults?: number;
}

/** The packages pi's loader serves an extension from its bundle (its `VIRTUAL_MODULES`); nothing else resolves. */
export const PI_EXTENSION_MODULES: readonly string[] = [
	"@earendil-works/pi-agent-core",
	"@earendil-works/pi-ai",
	"@earendil-works/pi-ai/compat",
	"@earendil-works/pi-ai/models",
	"@earendil-works/pi-ai/oauth",
	"@earendil-works/pi-ai/providers/all",
	"@earendil-works/pi-coding-agent",
	"@earendil-works/pi-tui",
	"@mariozechner/pi-agent-core",
	"@mariozechner/pi-ai",
	"@mariozechner/pi-ai/compat",
	"@mariozechner/pi-ai/models",
	"@mariozechner/pi-ai/oauth",
	"@mariozechner/pi-ai/providers/all",
	"@mariozechner/pi-coding-agent",
	"@mariozechner/pi-tui",
	"@sinclair/typebox",
	"@sinclair/typebox/compile",
	"@sinclair/typebox/value",
	"typebox",
	"typebox/compile",
	"typebox/value",
];

/** The name pi's loader gives an agent part's load errors: `<inline:dev3-extension:<id>>: <error>`. */
export function trustedExtensionName(id: string): string {
	return `dev3-extension:${id}`;
}

export function trustedExtensionLabel(id: string): string {
	return `<inline:${trustedExtensionName(id)}>`;
}

/** An agent part ready to import: the bytes that were hashed, never the file again. */
export interface VerifiedAgentPart {
	id: string;
	path: string;
	source: string;
}

export type ScanImports = (code: string) => readonly { path: string }[];

const bunScan: ScanImports = (code) => new Bun.Transpiler({ loader: "js" }).scanImports(code);

/**
 * `.require`, `?.require` or `["require"]` on `import.meta` / `module`, which Bun's import scan does not report. A lint,
 * so destructuring, escapes and computed keys stay unseen, and a comment naming the form is refused too.
 */
const UNSCANNED_REQUIRE = /(?<![\w$.])(?:import\.meta|module)\s*(?:\??\.\s*require\b|(?:\?\.)?\s*\[\s*["'`]require["'`]\s*\])/;

/**
 * Why this source may not load, or null. A lint against an author's unbundled dependency, not a boundary against
 * the author: a computed `import()`, `createRequire` or a child process still reach code nobody consented to.
 */
export function agentImportRefusal(code: string, scan: ScanImports = bunScan): string | null {
	let imports: readonly { path: string }[];
	try {
		imports = scan(code);
	} catch (error) {
		return `cannot be parsed as JavaScript (${String((error as Error)?.message ?? error)})`;
	}
	if (UNSCANNED_REQUIRE.test(code)) return "uses import.meta.require or module.require: an agent part must be one bundled file";
	for (const { path } of imports) {
		if (isBuiltin(path) || PI_EXTENSION_MODULES.includes(path)) continue;
		return `imports "${path}": an agent part may import only node builtins and the pi packages dev3 bundles`;
	}
	return null;
}

/**
 * The agent parts a turn loads, each read and hashed again here; what pi then runs is these bytes, not the file.
 * A foreign-code turn loads none whatever the host sent: the last hop before pi. A refused part is left out by its id.
 */
export function verifyTrustedExtensions(
	refs: readonly TrustedExtensionRef[],
	foreignCode: boolean,
	scan?: ScanImports,
): { parts: VerifiedAgentPart[]; refused: { id: string; why: string }[] } {
	if (foreignCode) return { parts: [], refused: [] };
	const parts: VerifiedAgentPart[] = [];
	const refused: { id: string; why: string }[] = [];
	for (const ref of refs) {
		let bytes: Buffer;
		try {
			bytes = readFileSync(ref.path);
		} catch {
			refused.push({ id: ref.id, why: "cannot be read" });
			continue;
		}
		if (createHash("sha256").update(bytes).digest("hex") !== ref.sha256) {
			refused.push({ id: ref.id, why: "is not the code that was consented to" });
			continue;
		}
		const source = bytes.toString("utf8");
		const refusal = agentImportRefusal(source, scan);
		if (refusal) refused.push({ id: ref.id, why: refusal });
		else parts.push({ id: ref.id, path: ref.path, source });
	}
	return { parts, refused };
}

interface PartJiti {
	evalModule(source: string, options: { filename: string; async: boolean; forceTranspile: boolean }): unknown;
}

/** What the worker needs from pi to import a part as pi would: its jiti and the modules it serves extensions. */
export interface PartLoader {
	createJiti(id: string, options: { moduleCache: boolean; fsCache: boolean; tryNative: boolean; virtualModules: Record<string, unknown> }): PartJiti;
	VIRTUAL_MODULES: Record<string, unknown>;
}

/** pi's extension factory for one verified part: it evaluates the hashed source, with no disk cache in between. */
export function verifiedPartFactory(loader: PartLoader, part: VerifiedAgentPart): (api: unknown) => Promise<void> {
	return async (api) => {
		const jiti = loader.createJiti(part.path, { moduleCache: false, fsCache: false, tryNative: false, virtualModules: loader.VIRTUAL_MODULES });
		const module = await jiti.evalModule(part.source, { filename: part.path, async: true, forceTranspile: true });
		const factory = typeof module === "function" ? module : (module as { default?: unknown } | null)?.default;
		if (typeof factory !== "function") throw new Error("does not export a factory function");
		await factory(api);
	};
}
