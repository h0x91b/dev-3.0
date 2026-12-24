/**
 * Builds the pi SDK into `dist/harness/` (copied into the app as `harness/`), the lazily
 * imported chunk the own-harness design (decisions/2026/12/09/own-harness-design.md, D1)
 * ships. Only the harness worker imports it; the main thread never does.
 *
 * esbuild, not `bun build`: Bun 1.3.14's bundler NON-DETERMINISTICALLY emits an undeclared
 * `Type2` for pi-ai's `Type` re-export (5 of 6 builds of the same input), and every pi extension
 * that imports `Type` then fails to load. Not rolldown either: its output evaluates pi's lazy
 * modules eagerly, +66 MB (split) to +250 MB (one file) of footprint at load. esbuild keeps
 * them lazy and is what pi's own release uses.
 *
 * What else a plain bundle of pi gets wrong outside its own node_modules:
 * - `undici` and `node-fetch` stay external: Bun's built-ins replace them at run time;
 * - `PI_BUNDLED_NODE=true` switches file extensions to pi's embedded virtual modules;
 * - bundled-node codemode spawns its worker from a data: URL, which Bun rejects (NameTooLong),
 *   so it is pointed at the shipped `codemode-worker.js` next to the chunk;
 * - image resizing runs in pi's own short-lived `image-resize-worker.js`, shipped next to the chunk;
 * - `quickjs.wasm` and `photon_rs_bg.wasm` are copied next to the chunk;
 * - pi's `sanitizeSurrogates` runs a regex Bun interprets over every message of every request, so
 *   it first asks the engine whether there is anything to remove;
 * - pi walks up from the chunk for a package.json (it found dev3's own), so one is written.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
// `// @bun` first: Bun then skips its runtime transpiler for this file. Without it the first
// import after every install costs ~270 MB of footprint and ~220 ms (cached afterwards).
const BANNER =
	'// @bun\nimport { createRequire as __piCreateRequire } from "node:module"; const require = __piCreateRequire(import.meta.url);';
const PI_PACKAGE = join(ROOT, "node_modules", "@earendil-works", "pi-coding-agent");
export const HARNESS_OUT_DIR = join(ROOT, "dist", "harness");

async function bundle(entry: string, outfile: string): Promise<void> {
	const esbuild = await import("esbuild");
	await esbuild.build({
		entryPoints: [entry],
		outfile,
		bundle: true,
		platform: "node",
		format: "esm",
		target: "esnext",
		// `// @bun` also skips the transpiler that supplies CommonJS's `__dirname` (photon reads
		// its wasm through it), so every free use is pointed at the output file's own directory.
		define: { PI_BUNDLED_NODE: "true", __dirname: "import.meta.dirname", __filename: "import.meta.filename" },
		banner: { js: BANNER },
		// Bun provides these itself (as `bun build --target=bun` assumes); the npm undici does not
		// run under Bun (`webidl.util.markAsUncloneable is not a function`).
		external: ["undici", "node-fetch"],
		logLevel: "warning",
	});
}

/** Bun cannot start a ~100 KB data: URL worker; use the file URL pi already resolved. */
export function useCodemodeWorkerFile(source: string): string {
	const dataUrl =
		"codemodeWorkerDataUrl ??= new URL(`data:text/javascript;base64,${readFileSync(specifier).toString(\"base64\")}`);";
	const count = source.split(dataUrl).length - 1;
	if (count !== 1) throw new Error(`[build-harness-chunk] expected one codemode data: URL, found ${count}`);
	return source.replace(dataUrl, "codemodeWorkerDataUrl ??= specifier;");
}

/**
 * Returns text without broken characters (halves of surrogate pairs) as it is, before pi's clean-up regex sees it.
 * `isWellFormed()` is false exactly when that regex would remove something.
 */
export function skipCleanText(source: string): string {
	const head = "function sanitizeSurrogates(text) {\n";
	const cleanUp = String.raw`  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");`;
	const count = source.split(head + cleanUp).length - 1;
	if (count !== 1) throw new Error(`[build-harness-chunk] expected one sanitizeSurrogates as dev3 knows it, found ${count}`);
	return source.replace(head + cleanUp, () => `${head}  if (text.isWellFormed()) return text;\n${cleanUp}`);
}

/** Builds the chunk into `outDir` (tests build their own copy). Returns pi's version, or null when pi is absent. */
export async function buildHarnessChunk(outDir = HARNESS_OUT_DIR): Promise<string | null> {
	rmSync(outDir, { recursive: true, force: true });
	mkdirSync(outDir, { recursive: true });
	if (!existsSync(join(PI_PACKAGE, "package.json"))) {
		// Same rule as bifrost: an absent optional payload ships an empty dir, never a broken build.
		console.warn("[build-harness-chunk] @earendil-works/pi-coding-agent is not installed: dist/harness stays empty");
		return null;
	}
	const pkg = JSON.parse(readFileSync(join(PI_PACKAGE, "package.json"), "utf8"));
	const chunk = join(outDir, "pi-sdk.js");
	await bundle(join(ROOT, "src/bun/harness/pi-entry.ts"), chunk);
	await bundle(join(PI_PACKAGE, "dist/extensions/codemode/worker.js"), join(outDir, "codemode-worker.js"));
	// Without it pi resizes images in-process, and photon's WASM memory (~300 MB after one
	// 2600 px image) then stays in the harness worker until it is recycled.
	await bundle(join(PI_PACKAGE, "dist/utils/image-resize-worker.js"), join(outDir, "image-resize-worker.js"));
	// One flat directory: pi resolves its workers and wasm next to `import.meta.url`.
	const holders = readdirSync(outDir).filter((f) => f.endsWith(".js")).map((f) => join(outDir, f)).filter(
		(f) => readFileSync(f, "utf8").includes("codemodeWorkerDataUrl ??="),
	);
	if (holders.length !== 1) throw new Error(`[build-harness-chunk] codemode worker URL found in ${holders.length} files`);
	writeFileSync(holders[0], useCodemodeWorkerFile(readFileSync(holders[0], "utf8")));
	writeFileSync(chunk, skipCleanText(readFileSync(chunk, "utf8")));

	for (const asset of ["@silvia-odwyer/photon-node/photon_rs_bg.wasm", "quickjs-wasi/quickjs.wasm"]) {
		const from = require.resolve(asset, { paths: [PI_PACKAGE] });
		copyFileSync(from, join(outDir, asset.slice(asset.lastIndexOf("/") + 1)));
	}
	writeFileSync(
		join(outDir, "package.json"),
		`${JSON.stringify({ name: pkg.name, version: pkg.version, type: "module", piConfig: pkg.piConfig }, null, 2)}\n`,
	);
	console.log(`[build-harness-chunk] pi ${pkg.version} → ${outDir}`);
	return pkg.version as string;
}

if (import.meta.main) await buildHarnessChunk(process.argv[2] ? resolve(process.argv[2]) : HARNESS_OUT_DIR);
