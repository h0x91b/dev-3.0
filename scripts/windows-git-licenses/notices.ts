/** Collects the licence texts of the shipped subset into NOTICES.txt. Called by pin.ts. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { download, fetchPinned, here, type Pins, run, type SourcePackage } from "./lib";
import { sourceEntries } from "./srcinfo";

const LICENSE_FILE = /^(copying|licen[cs]e|notice|copyright)([._-](?!.*\.(c|h|m4|py|pl|pm|sh|go|rs|texi)$).*)?$/i;
const ARCHIVE = /\.(tar(\.\w+)?|tgz|zip|crate)$/i;

export interface Text {
	/** Where the text comes from. */
	from: string;
	body: string;
}

const isLicense = (member: string, depth: number) => {
	const parts = member.split("/");
	return !member.endsWith("/") && parts.length <= depth && LICENSE_FILE.test(parts[parts.length - 1]);
};

function archiveTexts(archive: string, label: string, depth = 2): Text[] {
	return run(["tar", "-tf", archive], tmpdir())
		.split("\n")
		.filter((member) => isLicense(member, depth))
		.map((member) => ({ from: `${label}: ${member}`, body: run(["tar", "-xOf", archive, member], tmpdir()) }));
}

/** Unpacks a source package and returns `<dir>/<pkgbase>`; the caller removes `dir`. */
function unpack(archive: string): { dir: string; root: string; base: string } {
	const dir = mkdtempSync(join(tmpdir(), "dev3-src-"));
	run(["tar", "-xf", archive, "-C", dir], dir);
	const base = run(["tar", "-tf", archive], dir).split("/")[0];
	return { dir, root: join(dir, base), base };
}

/** For a source package whose binary package ships no licence file. */
function sourceTexts(source: SourcePackage, archive: string): Text[] {
	const { dir, root } = unpack(archive);
	try {
		return sourceEntries(readFileSync(join(root, ".SRCINFO"), "utf8")).flatMap((entry) => {
			const path = join(root, entry.file);
			if (!existsSync(path)) return [];
			if (statSync(path).isDirectory()) {
				if (!existsSync(join(path, "HEAD"))) return [];
				const git = (...args: string[]) => run(["git", `--git-dir=${path}`, ...args], dir);
				const ref = entry.ref ?? "HEAD";
				return git("ls-tree", "--name-only", ref)
					.split("\n")
					.filter((name) => LICENSE_FILE.test(name))
					.map((name) => ({ from: `${source.name}: ${entry.file}@${ref}:${name}`, body: git("show", `${ref}:${name}`) }));
			}
			if (ARCHIVE.test(entry.file)) return archiveTexts(path, source.name);
			return LICENSE_FILE.test(entry.file) ? [{ from: `${source.name}: ${entry.file}`, body: readFileSync(path, "utf8") }] : [];
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** The mingw-w64 C runtime is linked into every native executable, and its notice has to travel with them. */
function mingwRuntimeText(source: SourcePackage, archive: string): Text {
	const { dir, root } = unpack(archive);
	try {
		const ref = sourceEntries(readFileSync(join(root, ".SRCINFO"), "utf8"))[0].ref ?? "HEAD";
		const file = "COPYING.MinGW-w64-runtime/COPYING.MinGW-w64-runtime.txt";
		return { from: `${source.name}: ${file}`, body: run(["git", `--git-dir=${join(root, "mingw-w64")}`, "show", `${ref}:${file}`], dir) };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function fetched(url: string, cache: string, name: string): Promise<string> {
	const path = join(cache, "notices", name);
	if (!(await download(url, path))) throw new Error(`no ${url}`);
	return path;
}

export interface GoBuild {
	compiler: string;
	modules: { path: string; version: string }[];
}

export async function writeNotices(pins: Pins, cache: string, packaged: Map<string, Text[]>, go: GoBuild): Promise<void> {
	const perComponent: [string, string, Text[]][] = [];
	const bare: string[] = [];
	for (const source of pins.sources) {
		const archive = await fetchPinned(source.source, join(cache, "sources"));
		let texts = packaged.get(source.name) ?? [];
		if (!texts.length) texts = sourceTexts(source, archive);
		if (source.name.startsWith("mingw-w64-winpthreads-")) texts = [...texts, mingwRuntimeText(source, archive)];
		if (!texts.length) bare.push(source.name);
		perComponent.push([source.name, source.licenses.join(", "), texts]);
	}
	for (const extra of pins.extras) {
		perComponent.push([extra.name, extra.reason, archiveTexts(await fetchPinned(extra, join(cache, "sources")), extra.name)]);
	}
	for (const { path, version } of go.modules) {
		const zip = await fetched(`https://proxy.golang.org/${path.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`)}/@v/${version}.zip`, cache, `${path.replaceAll("/", "_")}@${version}.zip`);
		// Members are `<module>@<version>/…`, so the module's own depth is added to the usual two.
		const texts = archiveTexts(zip, `${path} ${version}`, path.split("/").length + 2);
		if (!texts.length) bare.push(path);
		perComponent.push([`${path} ${version}`, "Go module linked into git-lfs.exe", texts]);
	}
	for (const [name, url] of [
		[`Go ${go.compiler} standard library`, `https://raw.githubusercontent.com/golang/go/${go.compiler}/LICENSE`],
		["Mozilla Public License 2.0 (ca-certificates)", "https://www.mozilla.org/media/MPL/2.0/index.txt"],
		["Rust standard library (MIT)", "https://raw.githubusercontent.com/rust-lang/rust/1.87.0/LICENSE-MIT"],
		["Rust standard library (Apache-2.0)", "https://raw.githubusercontent.com/rust-lang/rust/1.87.0/LICENSE-APACHE"],
	]) {
		const file = await fetched(url, cache, name.replace(/\W+/g, "-"));
		perComponent.push([name, "linked or bundled", [{ from: url, body: readFileSync(file, "utf8") }]]);
	}

	// One copy of each text; the list above it says who uses it.
	const bodies = new Map<string, { id: number; from: string }>();
	const lines = ["COMPONENTS (name, declared licence, texts below)", ""];
	for (const [name, licenses, texts] of perComponent) {
		const ids = texts.map(({ from, body }) => {
			const text = body.replaceAll("\r\n", "\n").trimEnd();
			if (!bodies.has(text)) bodies.set(text, { id: bodies.size + 1, from });
			return (bodies.get(text) as { id: number }).id;
		});
		lines.push(`${name} | ${licenses || "none declared"} | ${[...new Set(ids)].map((id) => `[${id}]`).join(" ") || "no licence file upstream"}`);
	}
	for (const [body, { id, from }] of bodies) lines.push("", "=".repeat(78), `[${id}] ${from}`, "=".repeat(78), "", body);
	writeFileSync(join(here, "NOTICES.txt"), `${lines.join("\n").replace(/[ \t]+$/gm, "").replace(/^ +\t/gm, "\t")}\n`);
	console.log(`NOTICES.txt: ${perComponent.length} components, ${bodies.size} distinct texts; no licence file: ${bare.join(", ") || "none"}`);
}
