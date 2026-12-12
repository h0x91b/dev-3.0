/**
 * The worker's last check on the trusted tier before pi imports anything
 * (`decisions/2026/12/13/harness-trusted-tier-extensions.md`, review 2593 W2b and W3). Worker-side, no pi import.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";

/** An installed extension's agent part, as the host verified and copied it: a content-addressed file. */
export interface TrustedExtensionRef {
	id: string;
	path: string;
	sha256: string;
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
	"typebox/compile",
	"typebox/value",
];

export type ScanImports = (code: string) => readonly { path: string }[];

const bunScan: ScanImports = (code) => new Bun.Transpiler({ loader: "js" }).scanImports(code);

/**
 * Why this source may not load, or null. Consent covers one file: a sibling `./lib.js` or a bare package found up
 * the tree would run code nobody consented to, so only builtins and pi's own packages may be imported by name.
 */
export function agentImportRefusal(code: string, scan: ScanImports = bunScan): string | null {
	let imports: readonly { path: string }[];
	try {
		imports = scan(code);
	} catch (error) {
		return `cannot be parsed as JavaScript (${String((error as Error)?.message ?? error)})`;
	}
	for (const { path } of imports) {
		if (isBuiltin(path) || PI_EXTENSION_MODULES.includes(path)) continue;
		return `imports "${path}": an agent part may import only node builtins and the pi packages dev3 bundles`;
	}
	return null;
}

/**
 * The agent parts a turn loads, each read and hashed again here, just before pi imports it. A foreign-code turn
 * loads none whatever the host sent: the last hop before pi. A failure is reported as pi reports a load error.
 */
export function verifyTrustedExtensions(
	refs: readonly TrustedExtensionRef[],
	foreignCode: boolean,
	scan?: ScanImports,
): { paths: string[]; errors: string[] } {
	if (foreignCode) return { paths: [], errors: [] };
	const paths: string[] = [];
	const errors: string[] = [];
	for (const ref of refs) {
		let bytes: Buffer;
		try {
			bytes = readFileSync(ref.path);
		} catch {
			errors.push(`${ref.path}: cannot be read`);
			continue;
		}
		if (createHash("sha256").update(bytes).digest("hex") !== ref.sha256) {
			errors.push(`${ref.path}: is not the code that was consented to`);
			continue;
		}
		const refusal = agentImportRefusal(bytes.toString("utf8"), scan);
		if (refusal) errors.push(`${ref.path}: ${refusal}`);
		else paths.push(ref.path);
	}
	return { paths, errors };
}
