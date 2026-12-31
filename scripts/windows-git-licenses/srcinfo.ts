/** Reads the `source` and checksum arrays of a source package's .SRCINFO. */

export interface SourceEntry {
	/** File or bare repository that `makepkg --allsource` puts beside the PKGBUILD. */
	file: string;
	/** Git revision, for a repository. */
	ref?: string;
	checksum?: { algorithm: string; hex: string };
}

const ALGORITHMS: Record<string, string> = { md5: "md5", sha1: "sha1", sha256: "sha256", sha512: "sha512", b2: "blake2b512" };

export function sourceEntries(srcinfo: string): SourceEntry[] {
	const values = new Map<string, string[]>();
	// The pkgbase section ends at the first `pkgname`.
	for (const match of srcinfo.split(/^pkgname = /m)[0].matchAll(/^\s*(\w+) = (.*)$/gm)) {
		values.set(match[1], [...(values.get(match[1]) ?? []), match[2].trim()]);
	}
	return [...values.keys()]
		.filter((key) => key === "source" || key.startsWith("source_"))
		.flatMap((key) => {
			const suffix = key.slice("source".length);
			return (values.get(key) as string[]).map((value, index) => {
				const [named, url] = value.includes("::") ? value.split(/::(.*)/) : [undefined, value];
				const vcs = /^(git\+|git:)/.test(url);
				const [address, fragment] = url.split("#");
				const last = (vcs ? address.split("?")[0].replace(/\/$/, "") : url).split("/").pop() as string;
				const file = named ?? (vcs ? last.replace(/\.git$/, "") : last);
				const entry: SourceEntry = { file };
				if (vcs) entry.ref = fragment?.split("=")[1]?.split("?")[0];
				else {
					for (const [prefix, algorithm] of Object.entries(ALGORITHMS)) {
						const hex = values.get(`${prefix}sums${suffix}`)?.[index];
						if (hex && hex !== "SKIP") entry.checksum = { algorithm, hex };
					}
				}
				return entry;
			});
		});
}
