import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "../src/bun/spawn";
import { addGitLicenses } from "./windows-git-licenses/stage";

import { fetchPinned, type Pins } from "./windows-git-licenses/lib";

const rg = "ripgrep-16.0.0-x86_64-pc-windows-msvc";
const ripgrep = {
	url: `https://github.com/BurntSushi/ripgrep/releases/download/16.0.0/${rg}.zip`,
	sha256: "f418ae83e63046a94a7b5f3a44bf3a169f66e689164856ecee02547131c73931",
};

// MinGit ships dash, not Bash. Keep the real launchers, MSYS tools, Git transports, LFS and licences, not the GUI, editors, GCM, Perl or SVN.
const keep = [
	/^(LICENSE.txt|README.portable|bin\/.*|cmd\/git(?:-receive-pack|-upload-pack)?\.exe)$/,
	/^etc\/(?:fstab|gitattributes|inputrc|msystem.*|nsswitch.conf|package-versions.txt|ssh\/.*)$/,
	/^(ucrt64|usr)\/share\/licenses\//,
	/^ucrt64\/(?:etc\/|share\/(git-core|pki)\/|bin\/(?:git(?:-lfs|-upload-pack|-receive-pack|-upload-archive)?\.exe|curl\.exe|lib(?!Skia|Harf).*\.dll|zlib1\.dll)$)/,
	/^ucrt64\/libexec\/git-core\/(?:git(?!-gui|-citool|-send-email|-update$)|mergetools\/)/,
	/^usr\/(?:ssl\/|share\/(?:awk|terminfo)\/|lib\/ssh\/)/,
	/^usr\/bin\/(?:msys-(?!svn|perl|serf|apr).*\.dll|(?:bash|sh|awk|gawk|cat|chmod|cp|cut|cygpath|date|diff|dirname|basename|du|echo|env|expr|false|find|grep|gzip|head|id|less|ln|ls|mkdir|mktemp|mv|patch|printf|ps|pwd|readlink|realpath|rm|rmdir|sed|seq|sha256sum|sleep|sort|ssh|ssh-keygen|ssh-keyscan|stat|tail|tar|tee|test|touch|tr|true|uname|uniq|wc|which|xargs|base64|cmp|comm|dd|df|file|kill|od|paste|split|timeout|tty|whoami|yes)\.exe)$/,
];

export function stageGit(from: string, to: string): void {
	for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		const name = relative(from, path).replaceAll("\\", "/");
		if (!keep.some((rule) => rule.test(name))) continue;
		const dest = join(to, name);
		mkdirSync(dirname(dest), { recursive: true });
		copyFileSync(path, dest);
	}
	const config = readFileSync(join(from, "etc/gitconfig"), "utf8").replace(/\[credential\][^[]*/, "");
	writeFileSync(join(to, "etc/gitconfig"), config);
}

export async function packageWindowsTools(resources: string): Promise<void> {
	const { portableGit } = JSON.parse(readFileSync(join(import.meta.dir, "windows-git-licenses/pins.json"), "utf8")) as Pins;
	const to = join(resources, "git");
	const temp = mkdtempSync(join(tmpdir(), "dev3-git-"));
	try {
		const archive = await fetchPinned(portableGit, temp);
		const zip = await fetchPinned(ripgrep, temp);
		const root = join(temp, "git");
		const unpack = spawnSync([archive, "-y", `-o${root}`], { cwd: temp, timeout: 120_000 });
		if (unpack.exitCode !== 0 || !existsSync(join(root, "bin/bash.exe"))) throw new Error(`PortableGit extraction failed: ${unpack.stderr}`);
		stageGit(root, to);
		addGitLicenses(to, portableGit.sha256);

		const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe");
		const unzip = spawnSync([tar, "-xf", zip], { cwd: temp, timeout: 30_000 });
		if (unzip.exitCode !== 0) throw new Error(`ripgrep extraction failed: ${unzip.stderr}`);
		const tools = join(resources, "ripgrep");
		mkdirSync(tools, { recursive: true });
		for (const file of ["rg.exe", "COPYING", "LICENSE-MIT", "UNLICENSE"]) copyFileSync(join(temp, rg, file), join(tools, file));
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

if (import.meta.main) await packageWindowsTools(resolve(process.argv[2]));
